import type { regionFrames } from './regions.ts';
import { streamMediaType, type RegionFrame } from '../streaming.ts';
import type { Context } from 'hono';
import type {
  InlinePolicy,
  LithonoData,
  PageMeta,
  SpeculationRulesConfig,
  ViewTransitionsConfig,
} from '../types.ts';
import type { ResolvedAssets } from './assets.ts';
import { productionDocument, resolveProductionStyle } from './production.ts';
import { deliveryContexts } from './region-context.ts';
import {
  DEFAULT_APP_HTML,
  cssForStyleTag,
  documentDataAndScripts,
  jsonForScript,
  escapeHtml,
  loadAppHtml,
  readCssFileEntries,
} from './document.ts';

const HYBRID_INLINE_MAX_BYTES = 4096;
const SHARED_LINKED_SHEET_RE =
  /(?:^|\/)(?:layout|ui-sdk|tokens|utilities|base|reset)(?:-[A-Za-z0-9_-]+)?\.css$/;

function shouldLinkInHybrid(href: string, cssText: string): boolean {
  if (SHARED_LINKED_SHEET_RE.test(href)) return true;
  return TEXT_ENCODER.encode(cssText).byteLength >= HYBRID_INLINE_MAX_BYTES;
}

function buildSpeculationRulesMarkup(config?: SpeculationRulesConfig): string {
  if (!config) return '';
  const opts = typeof config === 'object' ? config : {};
  const eagerness = opts.eagerness ?? 'moderate';
  const excludedPaths = [
    '/api/*',
    '/*logout*',
    '/*signout*',
    '/*\\?*_action=*',
    ...(opts.excludePaths ?? []),
  ];
  const rules = {
    prefetch: [
      {
        where: {
          and: [
            { href_matches: '/*' },
            ...excludedPaths.map((pattern) => ({ not: { href_matches: pattern } })),
            {
              not: {
                selector_matches:
                  '[data-lithono-no-prefetch], [download], [target], [rel~=external]',
              },
            },
          ],
        },
        eagerness,
      },
    ],
  };
  return `\n  <script type="speculationrules">${jsonForScript(rules)}</script>`;
}

function headMarkup(
  meta: PageMeta,
  assets: ResolvedAssets,
  inline: InlinePolicy,
  crossDocumentViewTransitions = false,
  speculationRules?: SpeculationRulesConfig
): string {
  const description = meta.description
    ? `  <meta name="description" content="${escapeHtml(meta.description)}">\n`
    : '';
  const title = `  <title>${escapeHtml(meta.title)}</title>\n`;
  const styles: string[] = [];
  const linked = new Set(assets.linkedStylesheets ?? []);
  const candidateHrefs = assets.stylesheets.filter((href) => !linked.has(href));
  const isProdStyles =
    Boolean(import.meta.env?.PROD) || Object.keys(productionDocument.styles).length > 0;

  if (inline === 'hybrid') {
    const hybridLinked: string[] = [];
    const hybridInline: Array<{ href: string; css: string }> = [];
    if (isProdStyles) {
      for (const href of candidateHrefs) {
        const style = resolveProductionStyle(href);
        if (!style) throw new Error(`Lithono: missing built CSS: ${href}`);
        if (shouldLinkInHybrid(style.href, style.text)) {
          hybridLinked.push(style.href);
        } else if (style.text.trim()) {
          hybridInline.push({ href: style.href, css: style.text });
        }
      }
    } else {
      for (const entry of readCssFileEntries(candidateHrefs)) {
        if (shouldLinkInHybrid(entry.href, entry.css)) {
          hybridLinked.push(entry.href);
        } else {
          hybridInline.push(entry);
        }
      }
    }
    for (const href of [...hybridLinked, ...assets.stylesheets.filter((h) => linked.has(h))]) {
      styles.push(`  <link rel="stylesheet" href="${escapeHtml(href)}">`);
    }
    for (const entry of hybridInline) {
      styles.push(
        `  <style data-lithono-css data-lithono-css-href="${escapeHtml(entry.href)}">${cssForStyleTag(entry.css)}</style>`
      );
    }
  } else {
    if (inline !== 'none') {
      if (isProdStyles && inline === 'styles') {
        for (const href of candidateHrefs) {
          const style = resolveProductionStyle(href);
          if (!style) throw new Error(`Lithono: missing built CSS: ${href}`);
          if (style.text.trim()) {
            styles.push(
              `  <style data-lithono-css data-lithono-css-href="${escapeHtml(style.href)}">${cssForStyleTag(style.text)}</style>`
            );
          }
        }
      } else if (isProdStyles) {
        const routeCss = candidateHrefs
          .map((href) => {
            const style = resolveProductionStyle(href);
            if (!style) throw new Error(`Lithono: missing built CSS: ${href}`);
            return style.text;
          })
          .join('\n');
        if (routeCss.trim()) {
          styles.push(`  <style data-lithono-css>${cssForStyleTag(routeCss)}</style>`);
        }
      } else {
        for (const entry of readCssFileEntries(candidateHrefs)) {
          styles.push(
            `  <style data-lithono-css data-lithono-css-href="${escapeHtml(entry.href)}">${cssForStyleTag(entry.css)}</style>`
          );
        }
      }
    }
    for (const href of assets.stylesheets.filter((href) => inline === 'none' || linked.has(href))) {
      styles.push(`  <link rel="stylesheet" href="${escapeHtml(href)}">`);
    }
  }
  if (crossDocumentViewTransitions) {
    styles.push('  <style data-lithono-view-transitions>@view-transition{navigation:auto}</style>');
  }
  const preloads = assets.modulePreloads
    .map((href) => `  <link rel="modulepreload" href="${escapeHtml(href)}">`)
    .join('\n');
  const speculation = buildSpeculationRulesMarkup(speculationRules);
  return `${title}${description}${styles.join('\n')}\n${preloads}${speculation}`;
}

type Updates = ReturnType<typeof regionFrames>;

const TEXT_ENCODER = new TextEncoder();

interface SplitEnvelope {
  prefix: string;
  afterBody: string;
  suffix: string;
  hasMeta: boolean;
  metaBefore: string;
  metaAfter: string;
}

const ENVELOPE_CACHE_LIMIT = 32;
const envelopeCache = new Map<string, SplitEnvelope>();

function splitEnvelope(envelope: string, lang: string): SplitEnvelope {
  const key = `${lang}\0${envelope}`;
  const cached = envelopeCache.get(key);
  if (cached) return cached;
  const withLang = envelope.replaceAll('{{lang}}', escapeHtml(lang));
  const withHead = withLang.replace('<!--lithono:head-->', '');
  const bodyAt = withHead.indexOf('<!--lithono:body-->');
  const rawPrefix = bodyAt === -1 ? withHead : withHead.slice(0, bodyAt);
  const rest = bodyAt === -1 ? '' : withHead.slice(bodyAt + '<!--lithono:body-->'.length);
  const dataAt = rest.indexOf('<!--lithono:data-->');
  const afterBody = dataAt === -1 ? rest : rest.slice(0, dataAt);
  const suffix = dataAt === -1 ? '' : rest.slice(dataAt + '<!--lithono:data-->'.length);
  const metaAt = rawPrefix.indexOf('<!--lithono:meta-->');
  const entry: SplitEnvelope =
    metaAt === -1
      ? {
          prefix: rawPrefix,
          afterBody,
          suffix,
          hasMeta: false,
          metaBefore: rawPrefix,
          metaAfter: '',
        }
      : {
          prefix: rawPrefix,
          afterBody,
          suffix,
          hasMeta: true,
          metaBefore: rawPrefix.slice(0, metaAt),
          metaAfter: rawPrefix.slice(metaAt + '<!--lithono:meta-->'.length),
        };
  if (envelopeCache.size >= ENVELOPE_CACHE_LIMIT) envelopeCache.clear();
  envelopeCache.set(key, entry);
  return entry;
}

function bodyResponse(c: Context, parts: AsyncGenerator<string>, updates?: Updates) {
  return c.body(
    new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const result = await parts.next();
            if (result.done) controller.close();
            else controller.enqueue(TEXT_ENCODER.encode(result.value));
          } catch (error) {
            updates?.cancel();
            controller.error(error);
          }
        },
        cancel() {
          updates?.cancel();
          return parts.return(undefined).then(() => {});
        },
      },
      { highWaterMark: 0 }
    )
  );
}

export function frameResponse(
  c: Context,
  first: { shell: string } | { state: unknown },
  updates: Updates
) {
  c.header('Content-Type', streamMediaType);
  c.header('X-Content-Type-Options', 'nosniff');
  async function* parts() {
    yield JSON.stringify(first) + '\n';
    for await (const frame of updates.frames) yield JSON.stringify(frame) + '\n';
  }
  return bodyResponse(c, parts(), updates);
}

// The closing sentinel only becomes visible to the observer after the entire
// preceding batch has been parsed, even across arbitrary network boundaries.
function documentFrame(id: string, frame: RegionFrame, context?: string[]) {
  const attrs = `data-lithono-delivery="${escapeHtml(id)}" data-region="${escapeHtml(frame.region)}" data-kind="${frame.type}"`;
  let body =
    'html' in frame
      ? frame.html
      : frame.type === 'value'
        ? `<script type="application/json">${jsonForScript(frame.value)}</script>`
        : '';
  if (context) {
    for (let i = context.length - 1; i >= 0; i--) {
      const tag = context[i];
      body = `<${tag}${i === context.length - 1 ? ' data-lithono-delivery-content' : ''}>${body}</${tag}>`;
    }
  }
  return `<div ${attrs}${context ? ' data-lithono-context' : ''}>${body}</div><template data-lithono-received></template>`;
}

export function streamPageResponse(
  c: Context,
  options: {
    meta: PageMeta;
    chunks: string[];
    updates?: Updates;
    data: LithonoData;
    assets: ResolvedAssets;
    lang?: string;
    inline?: InlinePolicy;
    viewTransitions?: ViewTransitionsConfig;
    speculationRules?: SpeculationRulesConfig;
    importScript?: string;
    envelope?: string;
  }
) {
  const {
    meta,
    chunks,
    data,
    assets,
    lang = 'en',
    inline = 'hybrid',
    viewTransitions,
    speculationRules,
    importScript,
    envelope = loadAppHtml(),
  } = options;

  const updates = options.updates;
  const enhanced = data.hydrate || data.elements.length > 0;
  const documentAssets = enhanced ? assets : { ...assets, modulePreloads: [], scripts: [] };

  c.header('Content-Type', 'text/html; charset=utf-8');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Vary', 'Accept, X-Lithono-Revalidate');

  const crossDocumentViewTransitions =
    typeof viewTransitions === 'object' &&
    viewTransitions.enabled !== false &&
    Boolean(viewTransitions.crossDocument);
  const split = splitEnvelope(envelope, lang);
  const head = headMarkup(
    meta,
    documentAssets,
    inline,
    crossDocumentViewTransitions,
    speculationRules
  );
  const prefix = split.hasMeta ? split.metaBefore + head + split.metaAfter : split.prefix;

  const scripts = documentDataAndScripts(data, documentAssets, importScript);
  const shellBody = chunks.length === 1 ? chunks[0]! : chunks.join('');
  if (!updates) {
    return c.body(prefix + shellBody + split.afterBody + scripts + split.suffix);
  }
  const asyncScripts = scripts.replaceAll('<script type="module"', '<script async type="module"');
  const shell = prefix + shellBody + split.afterBody + asyncScripts;
  if (c.req.header('Accept')?.includes(streamMediaType)) {
    return frameResponse(c, { shell: shell + split.suffix }, updates);
  }
  const contexts = deliveryContexts(shellBody);
  const suffix = split.suffix;
  const streamId = data.streamId!;
  let firstChunk: string | undefined = shell;
  async function* parts() {
    if (firstChunk !== undefined) {
      const out = firstChunk;
      firstChunk = undefined;
      yield out;
    }
    for await (const frame of updates!.frames) {
      const context = 'html' in frame ? contexts.get(frame.region) : undefined;
      yield documentFrame(streamId, frame, context);
    }
    yield suffix;
  }
  return bodyResponse(c, parts(), updates);
}

export { DEFAULT_APP_HTML, loadAppHtml };
