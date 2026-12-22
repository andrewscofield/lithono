import type { regionFrames } from './regions.ts';
import { streamMediaType, type RegionFrame } from '../streaming.ts';
import type { Context } from 'hono';
import type { InlinePolicy, LithonoData, PageMeta, ViewTransitionsConfig } from '../types.ts';
import type { ResolvedAssets } from './assets.ts';
import { productionDocument } from './production.ts';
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

function headMarkup(
  meta: PageMeta,
  assets: ResolvedAssets,
  inline: InlinePolicy,
  crossDocumentViewTransitions = false
): string {
  const description = meta.description
    ? `  <meta name="description" content="${escapeHtml(meta.description)}">\n`
    : '';
  const title = `  <title>${escapeHtml(meta.title)}</title>\n`;
  const styles: string[] = [];
  const linked = new Set(assets.linkedStylesheets ?? []);
  const inlineHrefs = assets.stylesheets.filter((href) => !linked.has(href));
  if (inline !== 'none') {
    if (import.meta.env?.PROD || Object.keys(productionDocument.styles).length > 0) {
      const routeCss = inlineHrefs
        .map((href) => {
          const style = productionDocument.styles[href];
          if (!style) throw new Error(`Lithono: missing built CSS: ${href}`);
          return style.text;
        })
        .join('\n');
      if (routeCss.trim()) styles.push(`  <style data-lithono-css>${cssForStyleTag(routeCss)}</style>`);
    } else {
      for (const entry of readCssFileEntries(inlineHrefs)) {
        styles.push(
          `  <style data-lithono-css data-lithono-css-href="${escapeHtml(entry.href)}">${cssForStyleTag(entry.css)}</style>`
        );
      }
    }
  }
  for (const href of assets.stylesheets.filter((href) => inline === 'none' || linked.has(href))) {
    styles.push(`  <link rel="stylesheet" href="${escapeHtml(href)}">`);
  }
  if (crossDocumentViewTransitions) {
    styles.push('  <style data-lithono-view-transitions>@view-transition{navigation:auto}</style>');
  }
  const preloads = assets.modulePreloads
    .map((href) => `  <link rel="modulepreload" href="${escapeHtml(href)}">`)
    .join('\n');
  return `${title}${description}${styles.join('\n')}\n${preloads}`;
}

type Updates = ReturnType<typeof regionFrames>;

function bodyResponse(c: Context, parts: AsyncGenerator<string>, updates?: Updates) {
  const encoder = new TextEncoder();
  return c.body(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await parts.next();
        if (result.done) controller.close();
        else controller.enqueue(encoder.encode(result.value));
      } catch (error) {
        updates?.cancel();
        controller.error(error);
      }
    },
    cancel() {
      updates?.cancel();
      return parts.return(undefined).then(() => {});
    },
  }, { highWaterMark: 0 }));
}

export function frameResponse(c: Context, first: { shell: string } | { state: unknown }, updates: Updates) {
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
  let body = 'html' in frame ? frame.html : frame.type === 'value'
    ? `<script type="application/json">${jsonForScript(frame.value)}</script>` : '';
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
    inline = 'styles',
    viewTransitions,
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
  const withLang = envelope.replaceAll('{{lang}}', escapeHtml(lang));
  const withHead = withLang
    .replace('<!--lithono:meta-->', headMarkup(meta, documentAssets, inline, crossDocumentViewTransitions))
    .replace('<!--lithono:head-->', '');
  const marker = '<!--lithono:body-->';
  const bodyAt = withHead.indexOf(marker);
  const prefix = bodyAt === -1 ? withHead : withHead.slice(0, bodyAt);
  const rest = bodyAt === -1 ? '' : withHead.slice(bodyAt + marker.length);
  const dataAt = rest.indexOf('<!--lithono:data-->');
  const afterBody = dataAt === -1 ? rest : rest.slice(0, dataAt);
  const suffix = dataAt === -1 ? '' : rest.slice(dataAt + '<!--lithono:data-->'.length);

  const scripts = documentDataAndScripts(data, assets, importScript);
  const shellBody = chunks.join('');
  const shell = prefix + shellBody + afterBody + (updates ? scripts.replaceAll('<script type="module"', '<script async type="module"') : scripts);
  if (updates && c.req.header('Accept')?.includes(streamMediaType)) {
    return frameResponse(c, { shell: shell + suffix }, updates);
  }
  async function* parts() {
    yield shell;
    if (updates) {
      let contexts: ReturnType<typeof deliveryContexts> | undefined;
      for await (const frame of updates.frames) {
        let context: string[] | undefined;
        if ('html' in frame) {
          contexts ??= deliveryContexts(shellBody);
          context = contexts.get(frame.region);
        }
        yield documentFrame(data.streamId!, frame, context);
      }
    }
    yield suffix;
  }
  return bodyResponse(c, parts(), updates);
}

export { DEFAULT_APP_HTML, loadAppHtml };
