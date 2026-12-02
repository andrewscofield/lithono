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
- **Use the HTML/CSS/TS trio** under `src/components/<tag>/`:
  - `<tag>.html`: component markup (no outer `render()` boilerplate)
  - `<tag>.css`: component styles
  - `<tag>.ts`: optional behavior, properties, and state
- Scaffold new components with `pnpm exec lithono generate <tag>`.
- When a component only needs presentation with zero client JS, omit `<tag>.ts` and use an **HTML + CSS fragment** (`<tag>.html` + `<tag>.css`).

## 3. Light DOM & Base Classes

- Extend `LithonoElement` (or `Lithono(LitElement)`) and set `static root = 'light' as const;`.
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
- `name` must be static. For conditional icons, wrap static `<lithono-icon>` tags in `<lithono-if>`:
  ```html
  <lithono-if when="${running}">
    <lithono-icon name="stop"></lithono-icon>
  </lithono-if>
  <lithono-if when="${!running}">
    <lithono-icon name="play"></lithono-icon>
  </lithono-if>
  ```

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
