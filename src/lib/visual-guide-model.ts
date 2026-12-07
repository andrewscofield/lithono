export type VisualZoom = 'blocks' | 'blueprint' | 'code';
export type VisualFocus = 'all' | 'layout' | 'page' | 'fragment' | 'component';
export type VisualView = 'source' | 'built';
export type VisualLayer = 'html' | 'css' | 'ts';
export type VisualControls = 'full' | 'minimal' | 'none';

export type ConnectionId = 'layout-slot' | 'loader-data' | 'fragment-inline' | 'trio-hydrate';

export interface VisualCodeLine {
  text: string;
  connection?: ConnectionId;
  note?: string;
}

export interface VisualFileSpec {
  id: string;
  region: Exclude<VisualFocus, 'all'>;
  name: string;
  path: string;
  layer: VisualLayer;
  runtime: 'server' | 'ssr' | 'browser';
  shortRole: string;
  lines: VisualCodeLine[];
}

export interface VisualRegionSpec {
  id: Exclude<VisualFocus, 'all'>;
  title: string;
  shortTitle: string;
  folder: string;
  badge: string;
  badgeTone: 'server' | 'zero-js' | 'browser';
  summary: string;
  owns: string;
  dataFlow: string;
}

export interface VisualConnectionSpec {
  id: ConnectionId;
  label: string;
  from: string;
  to: string;
  summary: string;
}

export interface VisualBuiltBucket {
  id: 'server' | 'ssr-html' | 'browser';
  step: string;
  title: string;
  badge: string;
  badgeTone: 'server' | 'zero-js' | 'browser';
  summary: string;
  fileIds: string[];
  outputPreview: string[];
}

export interface VisualGuideConfig {
  zoom: VisualZoom;
  focus: VisualFocus;
  view: VisualView;
  layers: VisualLayer[];
  compact: boolean;
  controls: VisualControls;
  expandHref: string;
}

const VALID_ZOOMS = new Set<VisualZoom>(['blocks', 'blueprint', 'code']);
const VALID_FOCUSES = new Set<VisualFocus>(['all', 'layout', 'page', 'fragment', 'component']);
const VALID_VIEWS = new Set<VisualView>(['source', 'built']);
const VALID_LAYERS = new Set<VisualLayer>(['html', 'css', 'ts']);
const VALID_CONTROLS = new Set<VisualControls>(['full', 'minimal', 'none']);

export const ZOOM_ORDER: readonly VisualZoom[] = ['blocks', 'blueprint', 'code'];

export function parseZoom(value: string | null | undefined, fallback: VisualZoom = 'blueprint'): VisualZoom {
  return value && VALID_ZOOMS.has(value as VisualZoom) ? (value as VisualZoom) : fallback;
}

export function parseFocus(value: string | null | undefined, fallback: VisualFocus = 'all'): VisualFocus {
  return value && VALID_FOCUSES.has(value as VisualFocus) ? (value as VisualFocus) : fallback;
}

export function parseView(value: string | null | undefined, fallback: VisualView = 'source'): VisualView {
  return value && VALID_VIEWS.has(value as VisualView) ? (value as VisualView) : fallback;
}

export function parseControls(
  value: string | null | undefined,
  fallback: VisualControls = 'full'
): VisualControls {
  return value && VALID_CONTROLS.has(value as VisualControls) ? (value as VisualControls) : fallback;
}

export function parseLayers(
  value: string | null | undefined,
  fallback: readonly VisualLayer[] = ['html', 'css', 'ts']
): VisualLayer[] {
  if (!value) return [...fallback];
  const parsed = value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item): item is VisualLayer => VALID_LAYERS.has(item as VisualLayer));
  return parsed.length > 0 ? [...new Set(parsed)] : [...fallback];
}

export function parseExpandHref(value: string | null | undefined, fallback = '/docs/visual-guide'): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\\\u0000-\u0020]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function parseVisualFenceMeta(meta: string | null | undefined): VisualGuideConfig {
  const raw = meta ?? '';
  const attr = (name: string): string | undefined => {
    const match = raw.match(new RegExp(`\\b${name}="([^"]*)"`));
    return match?.[1];
  };
  const compact = /\bcompact\b/.test(raw);
  const focus = parseFocus(attr('focus'), 'all');
  const zoom = parseZoom(attr('zoom'), compact ? 'blueprint' : 'blueprint');
  const view = parseView(attr('view'), 'source');
  const layers = parseLayers(attr('layers'), ['html', 'css', 'ts']);
  const controls = parseControls(attr('controls'), compact ? 'minimal' : 'full');
  const expandHref = parseExpandHref(attr('expand-href'), buildVisualGuideHref({ focus, zoom, view, layers }));
  return { zoom, focus, view, layers, compact, controls, expandHref };
}

export function buildVisualGuideHref(options: {
  focus?: VisualFocus;
  zoom?: VisualZoom;
  view?: VisualView;
  layers?: readonly VisualLayer[];
}): string {
  const params = new URLSearchParams();
  if (options.focus && options.focus !== 'all') params.set('focus', options.focus);
  if (options.zoom && options.zoom !== 'blueprint') params.set('zoom', options.zoom);
  if (options.view && options.view !== 'source') params.set('view', options.view);
  if (options.layers && options.layers.length < 3) params.set('layers', options.layers.join(','));
  const query = params.toString();
  return query ? `/docs/visual-guide?${query}` : '/docs/visual-guide';
}

export const VISUAL_REGIONS: Record<Exclude<VisualFocus, 'all'>, VisualRegionSpec> = {
  layout: {
    id: 'layout',
    title: 'Layout Shell',
    shortTitle: 'Layout',
    folder: 'src/pages/layout.*',
    badge: 'Shared Shell',
    badgeTone: 'server',
    summary: 'Wraps every page in shared navigation and chrome. Keeps its DOM mounted while pages swap inside <slot>.',
    owns: 'Top bar, shared navigation, and the <slot></slot> page outlet',
    dataFlow: 'layout.ts loader() → data.shopName',
  },
  page: {
    id: 'page',
    title: 'Page Route',
    shortTitle: 'Page',
    folder: 'src/pages/books/[slug]/page.*',
    badge: 'Server SSR',
    badgeTone: 'server',
    summary: 'Owns one URL (/books/:slug). Loads book data on the server and renders Lit HTML templates directly from data.*.',
    owns: 'URL params, server data loading, and composing the page body',
    dataFlow: 'page.ts loader() → data.book → page.html',
  },
  fragment: {
    id: 'fragment',
    title: 'HTML/CSS Component (0 JS)',
    shortTitle: 'HTML Component',
    folder: 'src/components/ui/book-badge/*',
    badge: 'Light-DOM · 0 JS',
    badgeTone: 'zero-js',
    summary:
      'Just .html + .css with no .ts file. Lithono auto-generates a tiny Light-DOM LithonoElement (static hydrate = false), renders <book-badge> on the server, collects book-badge.css, and ships zero JS.',
    owns: 'Reusable Light-DOM web components (badges, inputs, cards) without needing a .ts file',
    dataFlow: '<book-badge label="${data.book.status}"> → this.label inside book-badge.html',
  },
  component: {
    id: 'component',
    title: 'Component Trio',
    shortTitle: 'Component Trio',
    folder: 'src/components/stock-counter/*',
    badge: 'Browser Hydrated',
    badgeTone: 'browser',
    summary: 'Separate .ts, .html, and .css files compiled into one Lit element. Renders on the server, then hydrates for clicks & local state.',
    owns: 'Interactive UI state (this.quantity) and browser events (@click)',
    dataFlow: '.stock prop → this.stock + this.quantity',
  },
};

export const VISUAL_FILES: readonly VisualFileSpec[] = [
  {
    id: 'layout-ts',
    region: 'layout',
    name: 'layout.ts',
    path: 'src/pages/layout.ts',
    layer: 'ts',
    runtime: 'server',
    shortRole: 'Loads shared header data on the server',
    lines: [
      { text: 'export function loader() {', note: 'Server-only' },
      { text: "  return { shopName: 'Chapter House' };" },
      { text: '}' },
    ],
  },
  {
    id: 'layout-html',
    region: 'layout',
    name: 'layout.html',
    path: 'src/pages/layout.html',
    layer: 'html',
    runtime: 'ssr',
    shortRole: 'Shared shell markup with <slot> outlet',
    lines: [
      { text: '<header class="shop-bar">${data.shopName}</header>' },
      { text: '<main class="shop-main">', connection: 'layout-slot' },
      { text: '  <slot></slot>', connection: 'layout-slot', note: 'Active page renders here' },
      { text: '</main>', connection: 'layout-slot' },
    ],
  },
  {
    id: 'layout-css',
    region: 'layout',
    name: 'layout.css',
    path: 'src/pages/layout.css',
    layer: 'css',
    runtime: 'ssr',
    shortRole: 'Unscoped global bar, layout, and utility styling',
    lines: [
      { text: '.shop-bar { font-weight: 700; padding: 12px; }' },
      { text: '.shop-main { max-width: 44rem; margin: auto; }' },
    ],
  },
  {
    id: 'page-ts',
    region: 'page',
    name: 'page.ts',
    path: 'src/pages/books/[slug]/page.ts',
    layer: 'ts',
    runtime: 'server',
    shortRole: 'Loads this book on the server from params.slug',
    lines: [
      { text: 'export function loader({ params }: Loader) {', connection: 'loader-data', note: 'Server-only' },
      { text: '  const book = findBook(params.slug);', connection: 'loader-data' },
      { text: '  return { book };', connection: 'loader-data' },
      { text: '}' },
    ],
  },
  {
    id: 'page-html',
    region: 'page',
    name: 'page.html',
    path: 'src/pages/books/[slug]/page.html',
    layer: 'html',
    runtime: 'ssr',
    shortRole: 'Lit template reading data.* and composing components',
    lines: [
      { text: '<article class="book-card">' },
      { text: '  <book-badge label="${data.book.status}"></book-badge>', connection: 'fragment-inline', note: 'Passes label attr' },
      { text: '  <h1>${data.book.title}</h1>', connection: 'loader-data' },
      { text: '  ${when(data.book.inStock, () => html`', connection: 'trio-hydrate' },
      { text: '    <stock-counter .stock="${data.book.stock}"></stock-counter>', connection: 'trio-hydrate', note: 'Real Lit element' },
      { text: '  `)}', connection: 'trio-hydrate' },
      { text: '</article>' },
    ],
  },
  {
    id: 'page-css',
    region: 'page',
    name: 'page.css',
    path: 'src/pages/books/[slug]/page.css',
    layer: 'css',
    runtime: 'ssr',
    shortRole: 'Auto-scoped to this page via native @scope',
    lines: [
      { text: '.book-card { padding: 1.25rem; border-radius: 16px; }' },
      { text: '.book-card h1 { margin: 0.5rem 0; }' },
    ],
  },
  {
    id: 'fragment-html',
    region: 'fragment',
    name: 'book-badge.html',
    path: 'src/components/ui/book-badge/book-badge.html',
    layer: 'html',
    runtime: 'ssr',
    shortRole: 'HTML-only Light-DOM component — this.label auto-binds to label="..." (0 JS)',
    lines: [
      {
        text: '<span class="book-badge">${this.label}</span>',
        connection: 'fragment-inline',
        note: 'this.label ← label="..." attr',
      },
    ],
  },
  {
    id: 'fragment-css',
    region: 'fragment',
    name: 'book-badge.css',
    path: 'src/components/ui/book-badge/book-badge.css',
    layer: 'css',
    runtime: 'ssr',
    shortRole: 'Auto-scoped to <book-badge> and collected with route CSS',
    lines: [{ text: '.book-badge { border-radius: 999px; font-weight: 600; }' }],
  },
  {
    id: 'component-ts',
    region: 'component',
    name: 'stock-counter.ts',
    path: 'src/components/stock-counter/stock-counter.ts',
    layer: 'ts',
    runtime: 'browser',
    shortRole: 'Reactive Lit properties, local state, and click handler',
    lines: [
      { text: 'export default class StockCounter extends LithonoElement {' },
      { text: '  @property({ type: Number }) stock = 8;', connection: 'trio-hydrate' },
      { text: '  @state() quantity = 1;', connection: 'trio-hydrate' },
      { text: '  add = () => { this.quantity++; };' },
      { text: '}' },
    ],
  },
  {
    id: 'component-html',
    region: 'component',
    name: 'stock-counter.html',
    path: 'src/components/stock-counter/stock-counter.html',
    layer: 'html',
    runtime: 'browser',
    shortRole: 'Attached as StockCounter.prototype.render()',
    lines: [
      { text: '<div class="counter">' },
      { text: '  <span>Order: ${this.quantity} of ${this.stock}</span>', connection: 'trio-hydrate' },
      { text: '  <button @click="${this.add}">+ Add copy</button>' },
      { text: '</div>' },
    ],
  },
  {
    id: 'component-css',
    region: 'component',
    name: 'stock-counter.css',
    path: 'src/components/stock-counter/stock-counter.css',
    layer: 'css',
    runtime: 'ssr',
    shortRole: 'Auto-scoped to <stock-counter> via StockCounter.lithonoStyles',
    lines: [{ text: '.counter { display: flex; gap: 0.75rem; align-items: center; }' }],
  },
];

export const VISUAL_CONNECTIONS: readonly VisualConnectionSpec[] = [
  {
    id: 'layout-slot',
    label: 'Layout wraps Page',
    from: 'layout.html <slot>',
    to: 'page.html',
    summary: 'The active page renders inside layout.html’s <slot>. Navigating swaps the page while keeping the layout alive.',
  },
  {
    id: 'loader-data',
    label: 'Server Loader → Page HTML',
    from: 'page.ts loader()',
    to: 'page.html ${data.*}',
    summary: 'page.ts runs only on the server and passes plain JSON as data.* into page.html.',
  },
  {
    id: 'fragment-inline',
    label: 'HTML-Only Web Component (0 JS)',
    from: '<book-badge label="${data.book.status}">',
    to: 'ui/book-badge/book-badge.html (${this.label})',
    summary:
      'Without a .ts file, Lithono auto-generates a Light-DOM LithonoElement for <book-badge> with static properties = { label } and static hydrate = false — real web component in the DOM, zero JS in the browser.',
  },
  {
    id: 'trio-hydrate',
    label: 'Component Trio Hydrates',
    from: '<stock-counter> in page.html',
    to: 'stock-counter.{ts,html,css}',
    summary: 'Lithono merges stock-counter.html into StockCounter.prototype.render(), renders SSR HTML, and hydrates only this island in the browser.',
  },
];

export const VISUAL_BUILT_BUCKETS: readonly VisualBuiltBucket[] = [
  {
    id: 'server',
    step: '1',
    title: 'Stays on the Server',
    badge: 'Never sent to browser',
    badgeTone: 'server',
    summary: 'Route TypeScript files run loaders, database reads, and actions on the server, then pass plain JSON data to the HTML templates.',
    fileIds: ['layout-ts', 'page-ts'],
    outputPreview: [
      'layout.ts → { shopName: "Chapter House" }',
      'page.ts   → { book: { title: "The Native Web", stock: 8 } }',
    ],
  },
  {
    id: 'ssr-html',
    step: '2',
    title: 'Server HTML + Combined CSS',
    badge: 'Instant first paint',
    badgeTone: 'zero-js',
    summary:
      'Templates render full HTML on the server. <book-badge> renders as a real Light-DOM web component with zero browser JS (hydrate = false), and route/component CSS is collected once.',
    fileIds: ['layout-html', 'page-html', 'fragment-html', 'layout-css', 'page-css', 'fragment-css', 'component-css'],
    outputPreview: [
      '<style>/* layout + page + book-badge + stock-counter CSS */</style>',
      '<header>Chapter House</header>',
      '<article>',
      '  <book-badge label="In stock"><span class="book-badge">In stock</span></book-badge>',
      '  <h1>The Native Web</h1>...',
      '</article>',
    ],
  },
  {
    id: 'browser',
    step: '3',
    title: 'Hydrated Browser Island',
    badge: 'Small client JS',
    badgeTone: 'browser',
    summary: 'Only interactive components ship JavaScript. Lithono attaches stock-counter.html as StockCounter.prototype.render() and hydrates clicks in place.',
    fileIds: ['component-ts', 'component-html'],
    outputPreview: [
      'StockCounter.prototype.render = () => html`<div class="counter">...</div>`',
      'customElements.define("stock-counter", StockCounter)',
    ],
  },
];

export function visualSummaryMarkdown(config: VisualGuideConfig): string {
  const region = config.focus === 'all' ? null : VISUAL_REGIONS[config.focus];
  if (region) {
    return `> **Visual architecture (${region.title}):** ${region.summary} (${region.dataFlow}). Interactive view available at [${config.expandHref}](${config.expandHref}).`;
  }
  return `> **Visual architecture (Layout → Page → HTML Component & Component Trio):** \`layout.*\` wraps \`page.*\` through \`<slot>\`; \`page.ts\` runs on the server and feeds \`data.*\` to \`page.html\`; HTML/CSS-only components like \`<book-badge>\` auto-generate Light-DOM web components with zero JS; full component trios like \`<stock-counter>\` combine \`.ts\`, \`.html\`, and \`.css\` into hydrated browser islands. Interactive view available at [${config.expandHref}](${config.expandHref}).`;
}
