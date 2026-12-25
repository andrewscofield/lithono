# Lithono Agent Guide

Follow these conventions when building or modifying a Lithono application.

## 1. Architecture & File-Based Routing

- **Always use Lithono's Vite plugin and file-based router.** Configure `lithono.config.ts` (`defineConfig`) and `vite.config.ts` (`lithonoViteConfig()`). Never hand-roll a monolithic SPA `main.js`.
- **Routes live under `src/pages/`.** Each route folder uses reserved filenames:
  - `page.html`: route markup (receives loader data keys and `actions` directly)
  - `page.ts`: server-only `loader`, `actions`, `meta`, and optional `hydrate`
  - `page.css`: route stylesheet
  - `layout.html` / `layout.ts` / `layout.css`: shared shell with `<slot></slot>`
  - `middleware.ts`, `not-found.html`, `error.html`
- **Keep server and client boundaries strict.** Never import database, auth server, or `lithono/server` / `lithono/config` / `lithono/vite` modules into `src/components/`. Use `@/` for shared browser-safe modules in `src/lib/`.

## 2. Small Trio Components (`src/components/`)

- **Prefer small, focused components** (soft limit: **300 lines** per file). Split large views into child components.
- **Use the HTML/CSS/TS trio** under `src/components/<tag>/` or any nested folder like `src/components/forms/<tag>/` or `src/components/ui/<tag>/`:
  - `<tag>.html`: component markup (no outer `render()` boilerplate)
  - `<tag>.css`: component styles
  - `<tag>.ts`: optional behavior, properties, and state
- **Component tag names must be globally unique** across `src/components/**` (enforced by Vite, `lithono check`, and `lithono generate`).
- Scaffold new components with `pnpm exec lithono generate <tag>` or `pnpm exec lithono generate <folder>/<tag>`.
- When a component only needs presentation with zero client JS, omit `<tag>.ts` and use an **HTML + CSS Light-DOM component** (`<tag>.html` + `<tag>.css`) referencing attributes via `this.*` (e.g. `${this.label}`). Lithono auto-generates a Light-DOM `LithonoElement` with `static properties` and `static hydrate = false`.
- When a component only needs browser behavior with no markup (such as a bootstrap or event-bridge element), omit `<tag>.html` and `<tag>.css` and keep just `<tag>.ts` — Lithono still registers the tag from the filename and treats Lit's default `noChange` render as a no-op.
- **`.html` templates are HTML-first Lit `` html`...` `` template literals** (without the outer `` html`...` `` wrapper):
  - Standard Lit helpers (`html`, `nothing`, `repeat`, `choose`, `join`, `keyed`, `classMap`, `styleMap`, `ifDefined`, `live`, `unsafeHTML`) are auto-imported whenever referenced inside `${...}`.
  - **Guard empty components in `.ts`, not `.html`:** override `shouldRender(): boolean` on `LithonoElement` (e.g. `shouldRender() { return Boolean(this.item); }`) instead of wrapping the entire `.html` template in a conditional.
  - **Use native `hidden="${!cond}"` for simple optional text/decorative nodes** (Lithono compiles `hidden` to `?hidden`), and **compact `${cond ? html`...` : nothing}`** for structural, interactive, media, or child-component branches. Avoid `when(...)`, never wrap conditions in redundant `Boolean(...)`, and never use `${cond && html`...`}` (which renders `false`/`0` in Lit).
  - **Keep attributes HTML-clean:** pass booleans directly to ARIA states (`aria-pressed="${this.isSelected}"` instead of `${this.isSelected ? 'true' : 'false'}`), prefer `?data-*` attributes or `classMap` / `.ts` getters over chained inline attribute ternaries.
  - Write loops with `${items.map((item) => html`...`)}` or `${repeat(items, (item) => item.id, (item) => html`...`)}`.
  - Do not use deprecated `<lithono-if>` / `<lithono-each>` tags in new code.
  - In component `.html` files, reference class fields and handlers via `this.` (e.g. `${this.count}`, `@click="${this.increment}"`). In `page.html` / `layout.html`, prefer explicit `${data.*}`, `${params.*}`, and `${actions.*}`.

## 3. Light DOM & Base Classes

- Extend `LithonoElement` (or `Lithono(LitElement)`). Light DOM (`'light'`) is the default — omit `static root` unless opting into `'shadow'` or `'host'`.
- **Never invent a custom `View` base class** or manually override `createRenderRoot() { return this; }`.

## 4. Forms, Modals & Composition

- **Use native HTML forms with server `actions`:**
  ```html
  <form method="post" action="${actions.createItem.url}">
    <input name="title" required />
    <button type="submit">Save</button>
  </form>
  ```
  Validate inputs on the server with Zod schemas in `page.ts`.
- **Never write JS render-helper functions** such as `field(host, ...)` or `${this.renderModal()}`.
- **Compose real elements instead:** extract a child trio component, use an HTML/CSS fragment, or use `@ui-sdk/web` light-DOM primitives (`<ui-dialog>`, `<ui-select>`, `<ui-tabs>`, `<ui-toast-region>`).

## 5. Deduplicated Icons (`<lithono-icon>`)

- Store `.svg` icon files in `src/assets/icons/<name>.svg`.
- Render icons in templates with `<lithono-icon name="..."></lithono-icon>`:
  ```html
  <lithono-icon name="search" size="18" color="var(--muted)"></lithono-icon>
  ```
- **Never paste raw `<svg><path .../></svg>` into `src/pages/` or `src/components/` HTML templates.** `<lithono-icon>` compiles to a shared `virtual:lithono-icon/<name>` module so each icon's SVG is bundled once regardless of how many places use it.
- Always include the closing `</lithono-icon>` tag.
- `name` can be a static icon name (`name="search"`), a string-literal ternary (`name="${this.running ? 'stop' : 'play'}"`), or a sibling `.ts` getter/property typed or returning a closed string-literal union (`get mediaIcon(): 'user' | 'film'` → `<lithono-icon name="${this.mediaIcon}" size="24"></lithono-icon>`). All referenced icons are still statically bundled and tree-shaken. Use `hidden="${!cond}"` to toggle an icon's visibility cleanly without a ternary wrapper.

## 6. Clean Code & Formatting

- **Use `function` declarations** for all named functions, helpers, loaders, and actions (`export function loader(...)`, `export function formatMoney(...)`). Reserve `const` for data, config objects, and inline callbacks.
- **Leave breathing room:** blank lines between imports, top-level declarations, class methods, and logical blocks.
- **Keep modules single-purpose:** do not create kitchen-sink `ui.js` files mixing base classes, formatters, icons, and form builders.
- **Format with Prettier** (`htmlWhitespaceSensitivity: "ignore"`) so HTML never wraps awkwardly with `><`.

## 7. Verification Loop

Before finishing any change, run and pass:

```sh
pnpm check
pnpm typecheck
pnpm lint
pnpm format:check
```
