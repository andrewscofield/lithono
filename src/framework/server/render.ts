import './dom-shim.ts';
import { ElementRenderer, LitElementRenderer, render } from '@lit-labs/ssr';
import type { RenderInfo } from '@lit-labs/ssr';
import type { RenderResult } from '@lit-labs/ssr/lib/render-result.js';
import { LitElement } from 'lit';
import type { RootKind } from '../types.ts';
import { releaseSsrLightHost } from '../client/lit-ownership-compat.ts';

const CUSTOM_ELEMENT_TAG = /<([a-z][a-z0-9]*-[a-z0-9-]*)(?=[\s>/]|$)/g;
const DOCUMENT_FRAGMENT = 11;

// Lit's supported SSR lifecycle option wires context providers/consumers while
// suppressing asynchronous browser updates. Only framework hosts opt into it.
LitElementRenderer.renderOptions.push((element) => {
  const ctor = element.constructor as { root?: RootKind };
  if (ctor.root && typeof (element as { renderLight?: unknown }).renderLight === 'function') {
    return { connectedCallback: true };
  }
  return undefined;
});

type RenderRootKind = RootKind;

function renderRootKind(el: LitElement): RenderRootKind {
  const ctor = el.constructor as { root?: RenderRootKind };
  if (ctor.root === 'light' || ctor.root === 'host' || ctor.root === 'shadow') return ctor.root;
  const probe = el as LitElement & { createRenderRoot(): Node };
  if (typeof probe.createRenderRoot !== 'function') return 'shadow';
  let root: Node | undefined;
  try {
    root = probe.createRenderRoot();
  } catch {
    // Third-party Lit elements (Shadow DOM) may touch browser-only APIs here.
    return 'shadow';
  }
  if (root === el) return 'light';
  if (root && root.nodeType === DOCUMENT_FRAGMENT) return 'host';
  return 'shadow';
}

export class PlainElementRenderer extends ElementRenderer {
  static override matchesClass(ceClass: typeof HTMLElement) {
    return (
      Boolean(ceClass) &&
      !(ceClass.prototype instanceof LitElement) &&
      typeof (ceClass.prototype as { render?: unknown }).render === 'function'
    );
  }

  override renderAttributes() {
    return appendScopeAttribute(this.element, this.tagName, super.renderAttributes());
  }

  override renderShadow(renderInfo?: RenderInfo) {
    if (renderInfo) releaseSsrLightHost(renderInfo, this);
    return undefined;
  }

  override renderLight(_renderInfo?: RenderInfo) {
    const result = (this.element as { render?: () => unknown } | undefined)?.render?.();
    if (result == null) return [];
    if (typeof result === 'string') return [result];
    return [];
  }
}

function appendScopeAttribute(
  element: HTMLElement | undefined,
  tagName: string,
  attrs: ReturnType<ElementRenderer['renderAttributes']>
): ReturnType<ElementRenderer['renderAttributes']> {
  const ctor = (element?.constructor ?? customElements.get(tagName)) as
    | { lithonoScope?: boolean }
    | undefined;
  if (
    ctor?.lithonoScope &&
    !element?.hasAttribute?.('data-lithono-scope') &&
    !attrs.some((attr) => typeof attr === 'string' && attr.trimStart().startsWith('data-lithono-scope'))
  ) {
    return [...attrs, ' data-lithono-scope'];
  }
  return attrs;
}

export class LithonoElementRenderer extends LitElementRenderer {
  #rootKind?: RenderRootKind;

  override renderAttributes() {
    return appendScopeAttribute(this.element, this.tagName, super.renderAttributes());
  }

  private rootKind(): RenderRootKind {
    if (this.#rootKind) return this.#rootKind;
    const el = this.element as LitElement | undefined;
    this.#rootKind = el ? renderRootKind(el) : 'shadow';
    return this.#rootKind;
  }

  override renderShadow(renderInfo: RenderInfo) {
    // Returning any iterable — even an empty lit-part — makes Lit emit a
    // declarative shadow root. An empty shadow tree hides light-DOM children.
    if (this.rootKind() !== 'shadow') {
      releaseSsrLightHost(renderInfo, this);
      return undefined;
    }
    return super.renderShadow(renderInfo);
  }

  override renderLight(renderInfo: RenderInfo) {
    if (this.rootKind() === 'light') {
      return LitElementRenderer.prototype.renderShadow.call(this, renderInfo) ?? [];
    }
    // Third-party Lit elements do not implement `renderLight()`. The compiled template still has a
    // `renderLight()` child part inside them, so the output needs an empty part marker pair or every
    // later value in the template hydrates one slot off.
    if (this.rootKind() === 'shadow' || typeof (this.element as { renderLight?: unknown } | undefined)?.renderLight !== 'function') {
      return ['<!--lit-part--><!--/lit-part-->'];
    }
    return super.renderLight(renderInfo);
  }
}

export interface RenderedPage {
  chunks: string[];
  elements: string[];
}

function collectTags(html: string, into: Set<string>): void {
  CUSTOM_ELEMENT_TAG.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CUSTOM_ELEMENT_TAG.exec(html))) {
    if (match[1]) into.add(match[1]);
  }
}

const TEXTAREA_FIXUP_RE =
  /(<textarea\b[^>]*\bdata-lithono-textarea="([^"]*)"[^>]*>)(<\/textarea>)/g;

async function collectAsyncTail(
  prefix: string,
  firstPromise: Promise<unknown>,
  stack: Iterator<unknown>[]
): Promise<string> {
  let out = prefix;
  let current: unknown = await firstPromise;
  for (;;) {
    while (typeof current === 'function') {
      current = (current as () => unknown)();
    }
    if (typeof current === 'string') {
      out += current;
    } else if (Array.isArray(current)) {
      if (current.length > 0) stack.push(current[Symbol.iterator]());
    } else if (
      current !== null &&
      typeof current === 'object' &&
      typeof (current as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
    ) {
      stack.push((current as Iterable<unknown>)[Symbol.iterator]());
    } else if (
      current !== null &&
      (typeof current === 'object' || typeof current === 'function') &&
      typeof (current as { then?: unknown }).then === 'function'
    ) {
      current = await (current as Promise<unknown>);
      continue;
    } else if (current !== undefined) {
      throw new Error(`Unexpected value in RenderResult: ${String(current)} (${typeof current})`);
    }
    let nextValue: unknown;
    let found = false;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const step = top.next();
      if (step.done) {
        stack.pop();
        continue;
      }
      nextValue = step.value;
      found = true;
      break;
    }
    if (!found) return out;
    current = nextValue;
  }
}

/** Hybrid sync/async Lit SSR collector: zero Promises when templates are synchronous. */
function collectRenderResult(result: RenderResult): string | Promise<string> {
  let out = '';
  const stack: Iterator<unknown>[] = [result[Symbol.iterator]()];
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const step = top.next();
    if (step.done) {
      stack.pop();
      continue;
    }
    let value: unknown = step.value;
    while (value !== undefined) {
      while (typeof value === 'function') {
        value = (value as () => unknown)();
      }
      if (value === undefined) break;
      if (typeof value === 'string') {
        out += value;
        break;
      }
      if (Array.isArray(value)) {
        if (value.length > 0) stack.push(value[Symbol.iterator]());
        break;
      }
      if (
        value !== null &&
        typeof value === 'object' &&
        typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
      ) {
        stack.push((value as Iterable<unknown>)[Symbol.iterator]());
        break;
      }
      if (
        value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as { then?: unknown }).then === 'function'
      ) {
        return collectAsyncTail(out, value as Promise<unknown>, stack);
      }
      throw new Error(`Unexpected value in RenderResult: ${String(value)} (${typeof value})`);
    }
  }
  return out;
}

export interface RenderTemplateOptions {
  /** Finite list of candidate tags (e.g. client-only or unregistered elements) to check instead of a full-HTML regex scan. */
  candidateTags?: Iterable<string>;
}

function finalizeRendered(
  rawHtml: string,
  elements: Set<string>,
  options?: RenderTemplateOptions
): RenderedPage {
  const html = rawHtml.includes('data-lithono-textarea=')
    ? rawHtml.replace(
        TEXTAREA_FIXUP_RE,
        (_match, open: string, text: string, close: string) =>
          `${open}${text.startsWith('\n') ? '\n' : ''}${text}${close}`
      )
    : rawHtml;

  if (options?.candidateTags !== undefined) {
    for (const tag of options.candidateTags) {
      if (!elements.has(tag) && html.includes(`<${tag}`)) {
        elements.add(tag);
      }
    }
  } else {
    collectTags(html, elements);
  }

  return { chunks: [html], elements: [...elements] };
}

export async function renderPageTemplate(
  template: unknown,
  options?: RenderTemplateOptions
): Promise<RenderedPage> {
  const elements = new Set<string>();
  const result = render(template, {
    deferHydration: true,
    elementRenderers: [PlainElementRenderer, LithonoElementRenderer],
    customElementRendered: (tag) => elements.add(tag),
  });

  const collected = collectRenderResult(result);
  if (typeof collected === 'string') {
    return finalizeRendered(collected, elements, options);
  }
  return finalizeRendered(await collected, elements, options);
}
