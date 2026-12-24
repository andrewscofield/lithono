# Lithono

Lit-first, server-first web-component applications with Hono, Vite, Edge/Node SSR, native forms and navigation, opt-in URL-backed view state, WebMCP, and Vercel UI SDK (`@ui-sdk/web` / `@ui-sdk/core`) integration.

## Installation

```sh
pnpm install lithono lit hono
```

Or scaffold a starter application:

```sh
pnpm create lithono my-app
cd my-app
pnpm install
pnpm dev
```

The starter includes a server-rendered page and an interactive Lit counter. Server route modules export loaders, actions, and metadata; adjacent HTML/CSS files are compiled into inspectable modules.

## Stream a page

Return `defer()` for a single delayed value or `streamValues()` for a finite sequence from the page loader. The rendered layout and page shell arrive first. In the route's `regions` export, use `htmlRegion()` to render items on the server or `valueRegion()` to feed a browser component using `subscribeValues()`. On enhanced pages, rendered items are direct children of their named target by default. Add `data-lithono-batch-wrapper` to a target for one div per HTML yield.

The [streaming guide](dist/docs/rendering.md) ships in this package and includes a listings and map example, native and enhanced delivery, and a timing check.

## Entry points

| Import | Purpose |
| --- | --- |
| `lithono` | Browser-safe template helpers, action definitions, schemas, public types |
| `lithono/client` | Lit integration, context controllers, forms, URL subscriptions |
| `lithono/url` | Framework-neutral query parsing and serialization |
| `lithono/server` | Hono application, WinterTC DOM shim, and Lit SSR |
| `lithono/config` | Build configuration and deployment adapters (`node()`, `cloudflare()`, `vercel()`, `edge()`) |
| `lithono/vite` | Vite integration |
| `lithono/auth`, `lithono/auth/client` | Optional Better Auth integration |
| `lithono/animate` | Optional Anime.js integration |
| `lithono/ui` | Optional `@ui-sdk/core` `UiPrimitiveController` and primitive builders |
| `lithono/webmcp` | W3C WebMCP adapter, declarative form helpers, `document.modelContext` bridge, and reactive tool controller |

Install `better-auth`, `animejs`, `@ui-sdk/core`, or `@ui-sdk/web` only when using their integrations. Lit, Hono, and Vite are required peers. Lit SSR dependencies are pinned because light-DOM hydration includes a version-sensitive compatibility adapter.

## Build and deployment

```sh
pnpm typecheck
pnpm check
pnpm build
pnpm serve
```

Deploy `dist/client` and `dist/server`. Use `node()` (default) for Node.js servers, or `cloudflare()`, `vercel()`, and `edge()` in `lithono.config.ts` for bundled WinterTC/edge SSR targets. Configuration, document envelope, manifest, and processed route CSS are embedded during the build.

The framework does not minify JavaScript or CSS. The default CSS policy is `styles` (whole-route styles inlined once); use `none` for stylesheet links. Compatible Lit development modules are selected for readability and retain development diagnostics. Already-minified third-party packages remain limited by their supplied sources.

Native links and GET/POST forms are the baseline. URL query contracts are optional and shared by server loaders and subscribing client components. Transient interaction state stays local.

## Icons & AI Agents

- Place SVG icons in `src/assets/icons/<name>.svg` and render them with `<lithono-icon name="...">...</lithono-icon>` for deduplicated bundling across routes and components.
- See `AGENTS.md` (included in this package and in `create-lithono` starters) for Lithono's conventions on routing, trio components, native forms, and code style, and run `pnpm exec lithono check` to verify templates and conventions.

See `dist/docs/` (or the repository's `content/docs/`) for full documentation.
