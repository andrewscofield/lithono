export type ComponentShape = 'trio' | 'single-ts' | 'html-only';

export type ComponentLayer = 'html' | 'css' | 'ts';

export interface ComponentSourceFile {
  name: string;
  path: string;
  layer: ComponentLayer;
  role: string;
  lines: readonly string[];
}

export interface ComponentCompileStep {
  title: string;
  detail: string;
  tone: 'auto' | 'untouched' | 'zero-js';
}

export interface ComponentShapeSpec {
  id: ComponentShape;
  stepNumber: string;
  tabLabel: string;
  title: string;
  subtitle: string;
  folder: string;
  tagName: string;
  jsBadge: string;
  jsTone: 'browser' | 'zero-js';
  whenToUse: string;
  files: readonly ComponentSourceFile[];
  steps: readonly ComponentCompileStep[];
  compiledTitle: string;
  compiledLines: readonly string[];
  domPreview: readonly string[];
}

export interface ComponentGuideConfig {
  shape: ComponentShape;
  compact: boolean;
}

export const COMPONENT_SHAPE_ORDER: readonly ComponentShape[] = ['trio', 'single-ts', 'html-only'];

const SHAPE_SET = new Set<ComponentShape>(COMPONENT_SHAPE_ORDER);

export function parseComponentShape(
  value: string | null | undefined,
  fallback: ComponentShape = 'trio'
): ComponentShape {
  if (value && SHAPE_SET.has(value as ComponentShape)) return value as ComponentShape;
  return fallback;
}

export function parseComponentGuideFenceMeta(meta?: string | null): ComponentGuideConfig {
  const attrs = new Map<string, string>();
  const source = meta ?? '';
  for (const match of source.matchAll(/([a-z-]+)(?:="([^"]*)")?/gi)) {
    const key = match[1]?.toLowerCase();
    if (!key) continue;
    attrs.set(key, match[2] ?? 'true');
  }
  return {
    shape: parseComponentShape(attrs.get('shape'), 'trio'),
    compact: attrs.has('compact') && attrs.get('compact') !== 'false',
  };
}

export const COMPONENT_SHAPES: Record<ComponentShape, ComponentShapeSpec> = {
  trio: {
    id: 'trio',
    stepNumber: '1',
    tabLabel: 'Full Trio (.ts + .html + .css)',
    title: 'Full Component Trio',
    subtitle: 'Clean separation of logic, Lit template, and styles',
    folder: 'src/components/stock-counter/',
    tagName: 'stock-counter',
    jsBadge: 'Hydrated Island · Small JS',
    jsTone: 'browser',
    whenToUse: 'Default for interactive components with state, events, and readable HTML templates.',
    files: [
      {
        name: 'stock-counter.ts',
        path: 'src/components/stock-counter/stock-counter.ts',
        layer: 'ts',
        role: 'State, properties, and event handlers — no render() boilerplate',
        lines: [
          "import { property, state } from 'lit/decorators.js';",
          "import { LithonoElement } from 'lithono/client';",
          '',
          'export default class StockCounter extends LithonoElement {',
          "  static root = 'light' as const;",
          '  @property({ type: Number }) stock = 8;',
          '  @state() qty = 1;',
          '  add = () => { this.qty++; };',
          '}',
        ],
      },
      {
        name: 'stock-counter.html',
        path: 'src/components/stock-counter/stock-counter.html',
        layer: 'html',
        role: 'Compiled into StockCounter.prototype.render()',
        lines: [
          '<div class="counter">',
          '  <span>${this.qty} of ${this.stock}</span>',
          '  <button @click="${this.add}">+1</button>',
          '</div>',
        ],
      },
      {
        name: 'stock-counter.css',
        path: 'src/components/stock-counter/stock-counter.css',
        layer: 'css',
        role: 'Collected into static lithonoStyles',
        lines: ['.counter { display: flex; gap: 0.75rem; }'],
      },
    ],
    steps: [
      {
        title: 'Compile .html → prototype.render()',
        detail: 'Turns stock-counter.html into a Lit html`` method and auto-imports directives like when/repeat.',
        tone: 'auto',
      },
      {
        title: 'Scope & attach .css → static lithonoStyles',
        detail: 'Wraps stock-counter.css in @scope (stock-counter) to ([data-lithono-scope] > *) and stamps data-lithono-scope on the host.',
        tone: 'auto',
      },
      {
        title: 'Register <stock-counter> from filename',
        detail: 'Appends defineFromFilename("stock-counter", StockCounter) unless @customElement is already set.',
        tone: 'auto',
      },
    ],
    compiledTitle: 'Resulting Light-DOM Web Component',
    compiledLines: [
      'export default class StockCounter extends LithonoElement {',
      "  static root = 'light';",
      '  @property({ type: Number }) stock = 8;',
      '  @state() qty = 1;',
      '  add = () => { this.qty++; };',
      '}',
      'StockCounter.prototype.render = function () {',
      '  return html`<div class="counter">...</div>`;',
      '};',
      "StockCounter.lithonoStyles = ['/src/components/stock-counter/stock-counter.css'];",
      'StockCounter.lithonoScope = true;',
      "defineFromFilename('stock-counter', StockCounter);",
    ],
    domPreview: [
      '<stock-counter data-lithono-scope>',
      '  <div class="counter">',
      '    <span>1 of 8</span>',
      '    <button>+1</button>',
      '  </div>',
      '</stock-counter>',
    ],
  },
  'single-ts': {
    id: 'single-ts',
    stepNumber: '2',
    tabLabel: 'Single-file .ts (+ .css)',
    title: 'Standard Lit .ts Component',
    subtitle: 'Zero template-compiler magic — your own render() runs untouched',
    folder: 'src/components/stock-counter/',
    tagName: 'stock-counter',
    jsBadge: 'Hydrated Island · Small JS',
    jsTone: 'browser',
    whenToUse: 'Great when you prefer plain Lit TypeScript or want full manual control over render().',
    files: [
      {
        name: 'stock-counter.ts',
        path: 'src/components/stock-counter/stock-counter.ts',
        layer: 'ts',
        role: 'Standard Lit element with inline render() — no .html file',
        lines: [
          "import { html } from 'lit';",
          "import { property, state } from 'lit/decorators.js';",
          "import { LithonoElement } from 'lithono/client';",
          '',
          'export default class StockCounter extends LithonoElement {',
          "  static root = 'light' as const;",
          '  @property({ type: Number }) stock = 8;',
          '  @state() qty = 1;',
          '  render() {',
          '    return html`<div class="counter">',
          '      <span>${this.qty} of ${this.stock}</span>',
          '      <button @click=${() => this.qty++}>+1</button>',
          '    </div>`;',
          '  }',
          '}',
        ],
      },
      {
        name: 'stock-counter.css',
        path: 'src/components/stock-counter/stock-counter.css',
        layer: 'css',
        role: 'Optional sibling stylesheet — still collected automatically',
        lines: ['.counter { display: flex; gap: 0.75rem; }'],
      },
    ],
    steps: [
      {
        title: 'Your render() stays untouched',
        detail: 'Because there is no sibling .html file, Lithono does not touch or rewrite your render() method.',
        tone: 'untouched',
      },
      {
        title: 'Scope & attach .css → static lithonoStyles',
        detail: 'Automatically wraps sibling .css in native @scope (stock-counter) donut scoping and collects it for the route.',
        tone: 'auto',
      },
      {
        title: 'Register <stock-counter> from filename',
        detail: 'Appends defineFromFilename("stock-counter", StockCounter) unless @customElement is already set.',
        tone: 'auto',
      },
    ],
    compiledTitle: 'Resulting Light-DOM Web Component',
    compiledLines: [
      'export default class StockCounter extends LithonoElement {',
      "  static root = 'light';",
      '  // ...your exact properties and render() method untouched...',
      '  render() {',
      '    return html`<div class="counter">...</div>`;',
      '  }',
      '}',
      "StockCounter.lithonoStyles = ['/src/components/stock-counter/stock-counter.css'];",
      'StockCounter.lithonoScope = true;',
      "defineFromFilename('stock-counter', StockCounter);",
    ],
    domPreview: [
      '<stock-counter data-lithono-scope>',
      '  <div class="counter">',
      '    <span>1 of 8</span>',
      '    <button>+1</button>',
      '  </div>',
      '</stock-counter>',
    ],
  },
  'html-only': {
    id: 'html-only',
    stepNumber: '3',
    tabLabel: 'HTML + CSS Only (0 JS)',
    title: 'HTML + CSS Light-DOM Component',
    subtitle: 'No .ts file needed — auto-generates a static Light-DOM element',
    folder: 'src/components/ui/book-badge/',
    tagName: 'book-badge',
    jsBadge: 'SSR Only · 0 Browser JS',
    jsTone: 'zero-js',
    whenToUse: 'Ideal for repeatable UI partials like badges, form inputs, and cards that need zero client JS.',
    files: [
      {
        name: 'book-badge.html',
        path: 'src/components/ui/book-badge/book-badge.html',
        layer: 'html',
        role: 'Reads attributes via this.* — can live in any nested subfolder',
        lines: [
          '<span class="book-badge">',
          '  ${this.label}',
          '</span>',
        ],
      },
      {
        name: 'book-badge.css',
        path: 'src/components/ui/book-badge/book-badge.css',
        layer: 'css',
        role: 'Collected into static lithonoStyles automatically',
        lines: ['.book-badge { border-radius: 999px; font-weight: 600; }'],
      },
    ],
    steps: [
      {
        title: 'Scan this.* → static properties',
        detail: 'Finds this.label (and maps camelCase like this.helpText → help-text) to Lit properties.',
        tone: 'auto',
      },
      {
        title: 'Generate Light-DOM LithonoElement',
        detail: 'Wraps the template in GeneratedBookBadge extends LithonoElement with static root = "light".',
        tone: 'auto',
      },
      {
        title: 'Static hydrate = false → 0 JS',
        detail: 'No @event bindings found, so SSR renders real <book-badge> HTML and ships zero browser JS.',
        tone: 'zero-js',
      },
    ],
    compiledTitle: 'Auto-Generated Light-DOM Web Component',
    compiledLines: [
      'export default class GeneratedBookBadge extends LithonoElement {',
      "  static tagName = 'book-badge';",
      '  static hydrate = false;',
      "  static root = 'light';",
      '  static properties = { label: { type: String } };',
      "  static lithonoStyles = ['/src/components/ui/book-badge/book-badge.css'];",
      '  static lithonoScope = true;',
      '  render() {',
      '    return html`<span class="book-badge">${this.label}</span>`;',
      '  }',
      '}',
      "redefineCustomElement('book-badge', GeneratedBookBadge);",
    ],
    domPreview: [
      '<book-badge label="In stock" data-lithono-scope>',
      '  <span class="book-badge">In stock</span>',
      '</book-badge>',
    ],
  },
};

export function componentGuideSummaryMarkdown(config: ComponentGuideConfig): string {
  const spec = COMPONENT_SHAPES[config.shape];
  return `> **Component compilation (${spec.title}):** All three component shapes under \`src/components/**\` (Full Trio \`.ts+.html+.css\`, Single-file \`.ts+.css\`, and HTML+CSS-only with no \`.ts\`) compile to the same thing: a real Light-DOM \`LithonoElement\` web component. Currently showing **${spec.title}** (\`${spec.folder}\` → \`<${spec.tagName}>\`, ${spec.jsBadge}). Interactive diagram available at [/docs/visual-guide#how-components-compile](/docs/visual-guide#how-components-compile).`;
}
