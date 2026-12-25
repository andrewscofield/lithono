---
title: Components and ownership
description: Learn the minimum Lit concepts, use ordinary custom elements, and keep DOM updates owned by one renderer.
section: Learn Lithono
---

Use HTML and CSS for presentation first. A web component is useful when a repeated UI needs inputs, local state, lifecycle, or interaction. Lithono supports Lit components and ordinary custom elements.

## The smallest Lit mental model

A Lit component is an element class with a `render()` method. Reactive properties schedule updates when they change. Lit updates the relevant bindings rather than replacing the whole document. `html` is a tagged-template helper: it creates a renderable description of markup with dynamic values. A decorator such as `@property` or `@state` registers a field with Lit's update system; `@customElement` registers the class under an HTML tag.

```ts title="An ordinary Lit component"
import { LitElement, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';

@customElement('stock-badge')
export class StockBadge extends LitElement {
  @property({ type: Number }) stock = 0;

  render() {
    return html`<span>${this.stock > 0 ? `${this.stock} in stock` : 'Awaiting delivery'}</span>`;
  }
}
```

This ordinary Lit element owns a shadow root. Its registration module must be imported or configured. It does not become a light-DOM Lithono trio merely because it lives in an application.

## Use a light-DOM trio

```ts title="src/components/stock-counter/stock-counter.ts"
import { state } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';

export default class StockCounter extends LithonoElement {
  @state() quantity = 1;
  increment = () => { this.quantity++; };
}
```

```html title="src/components/stock-counter/stock-counter.html"
<p>Delivery preview: ${this.quantity} copies</p>
<button type="button" @click="${this.increment}">Add one</button>
```

The compiler attaches the sibling template and can register the class from its filename. `LithonoElement` renders into the light DOM (`'light'`) by default, so omit `static root` unless you explicitly opt into `'shadow'` or `'host'` (see [render roots](/docs/reference-elements#render-roots)). If you add `@customElement`, its tag must match the filename-derived tag. The CLI can generate a trio with `pnpm exec lithono generate stock-counter` (or into a subfolder with `pnpm exec lithono generate forms/input-field` — tag names must remain globally unique across `src/components/**`).

Local state here is a preview, not durable inventory. A real receipt still requires a server action.

### Choosing your component shape

Every component under `src/components/**/<tag>/` is a real web component, and you can pick whichever file layout fits best:

- **Full trio (`.ts` + `.html` + `.css`):** Separates markup from logic, auto-imports Lit helpers (`when`, `repeat`, etc.), and supports `<lithono-icon>`.
- **Single-file `.ts` (+ optional `.css`):** Omit `<tag>.html` and write a normal Lit ``render() { return html`...`; }`` method directly in `.ts` — or omit `render()` altogether for a renderless behavior-only element (such as an app bootstrap or event bridge). Lithono leaves your `render()` untouched while still registering the tag from the filename and collecting any adjacent `.css` file.
- **HTML + CSS only (no `.ts`):** Omit `<tag>.ts` and read attributes with `${this.label}` in `<tag>.html`. Lithono auto-generates a Light-DOM `LithonoElement` with `static hydrate = false` so it renders on the server with zero client JS.

```lithono-component-visual shape="trio" compact
```

```lithono-visual zoom="blueprint" focus="component" compact
```

## Bind properties and attributes deliberately

Lit-style `.property` bindings pass JavaScript values. Attribute bindings pass serialized attribute values. Boolean `?attribute` bindings add or remove the attribute. Event `@event` bindings attach listeners.

Use a property for a structured product object. Use a string attribute for an element identifier or accessible label. See the [component directory](/components) for verified integrations.

## One owner per rendered region

The layout owns its shell. The page owns its template. A component owns its rendered light DOM or shadow root. Parent-provided content retains its composition contract.

Do not let a parent renderer, custom element, and chart library all replace the same subtree. Give a third-party widget a dedicated container and release resources when disconnected.

Use stable record keys when rendering reorderable lists. Row identity is important for focused controls and unfinished edits.

## Server-safe versus browser-only modules

A component imported during SSR must tolerate the server environment. DOM access belongs in browser lifecycle code, not unguarded top-level evaluation.

For a genuinely browser-only module, configure an element registration with `mode: 'client-only'` and render useful fallback HTML. This is how the documentation's copy controls enhance already-highlighted server markup.

## Headless light-DOM primitives with Vercel UI SDK

`@ui-sdk/web` provides accessible, unstyled custom element parts (`<ui-tabs>`, `<ui-dialog>`, `<ui-combobox>`, `<ui-field>`, and more) that render in the light DOM and wrap native `<button>`, `<input>`, and `<label>` controls without overwriting Lit hydration markers.

Enable automatic per-route lazy loading for `<ui-*>` tags in `lithono.config.ts` with `uiSdk: true` (or spread `uiSdkElements()` into `elements`):

```ts title="lithono.config.ts"
import { defineConfig, node } from 'lithono/config';

export default defineConfig({
  adapter: node(),
  uiSdk: true,
});
```

When `@ui-sdk/web/agent` is also used in client code (`createAgent` + `registerTools`), `lithono/webmcp` bridges `document.modelContext` and `navigator.modelContext` so widget-level `snapshot`, `query`, and `act` tools register alongside route action and form tools. See [configuration](/docs/reference-config) and [WebMCP](/docs/webmcp).

To enhance your own light-DOM components with `@ui-sdk/core` behaviors without writing ARIA/roving-focus plumbing by hand, install `@ui-sdk/core` and attach `UiPrimitiveController` from `lithono/ui` alongside the concise primitive builders (`defineChoicePrimitive`, `defineDisclosurePrimitive`, `defineTogglePrimitive`, `defineTabsPrimitive`) or raw `@ui-sdk/core` primitives:

```ts title="src/components/ui-rating-stars/ui-rating-stars.ts"
import { html } from 'lit';
import { property } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';
import { UiPrimitiveController, defineChoicePrimitive } from 'lithono/ui';

export const ratingPrimitive = defineChoicePrimitive({
  name: 'rating',
  slot: 'star',
  valueType: 'number',
  defaultValue: 0,
});

export default class UiRatingStars extends LithonoElement {
  @property({ type: Number, reflect: true }) value = 0;

  rating = new UiPrimitiveController(this, ratingPrimitive, {
    itemSelector: 'button[data-value]',
    getOptions: () => ({
      value: this.value,
      onValueChange: (next) => { this.value = next; },
    }),
  });

  render() { return html``; }
}
```

In `page.html` and `layout.html` templates, `LithonoPage` and `LithonoLayout` also listen for UI SDK change events (`valuechange`, `checkedchange`, `openchange`, `itemselect`) when an element declares `data-url-param="<name>"` or `data-action="<actionName>"`, automatically syncing URL state or invoking route actions while enabling page hydration.

## Deduplicated icons with `<lithono-icon>`

Keep raw `<svg>` paths out of page and component templates. Store standalone `.svg` files under `src/assets/icons/<name>.svg` and render them with `<lithono-icon>`:

```html
<button type="button">
  <lithono-icon name="search" size="18" color="var(--muted)"></lithono-icon>
  Search
</button>
```

At compile time, `<lithono-icon name="search">` compiles to a shared `virtual:lithono-icon/search` module import. Even if an icon appears across twenty templates, its SVG markup is bundled once and unused icons in `src/assets/icons/` are omitted.

- `size` sets both `width` and `height` unless `width` or `height` is passed explicitly.
- `color` injects `color: ...` on the `<svg>`, and icons without an explicit `fill` or `stroke` default to `fill="currentColor"`.
- Decorative icons default to `aria-hidden="true"` unless `aria-label`, `aria-labelledby`, or `role="img"` is provided.
- Always include the closing `</lithono-icon>` tag, and use standard Lit expressions like `${running ? html`<lithono-icon name="stop"></lithono-icon>` : html`<lithono-icon name="play"></lithono-icon>`}` for conditional icons.

See [rendering](/docs/rendering), [reactive controllers](/docs/reference-controllers), [configuration](/docs/reference-config), and [styling](/docs/styling) for the related boundaries.

For a complete component application rather than a small illustrative snippet, run [the executable lifecycle checkpoint](/docs/executable-examples). Its actual source is typechecked and exercised for subscriptions, browser lifecycle cleanup, native fallback, and reduced motion.
