---
title: Upgrading and verification
description: Upgrade the framework deliberately and distinguish package, database, rendering, and provider checks.
section: Guides
---

The alpha is evolving. Record the framework version, Lit version, runtime, and lockfile used by your application before upgrading.

## Upgrade a consumer application

1. Review release notes and changes to public contracts.
2. Update the installed framework package and the tested peer versions together where required.
3. Run TypeScript and `lithono check`.
4. Rebuild both server and client output.
5. Exercise initial SSR, hydration, navigation, and mutation recovery.

Do not deploy a new server with stale browser assets or retain old generated templates after a compiler update.

## Hono v5, Anime.js v5, and optional peer updates

- **Apps that only list `lithono` and `lit`:** If your app does not import `hono`, `@hono/node-server`, `animejs`, or `@ui-sdk/*` directly, updating `lithono` brings in `hono@^5.0.0` automatically with no extra package changes.
- **Apps that explicitly list `hono`** (custom API routers, plugins, middleware, or `src/server.ts`): Bump `hono` to `^5.0.0` so a single Hono version is installed and `Context`/`Hono` types match `lithono/server`. Review Hono v5 breaking changes:
  - `c.req.query()` / `c.req.queries()` without a key now return `string | undefined` values.
  - `c.req.json()` now returns `Promise<unknown>` instead of `Promise<any>`.
  - Runtime adapters moved from `hono/*` to scoped `@hono/*` packages (`hono/cloudflare-pages` was removed in favor of Workers with static assets).
  - Non-`Error` throws are wrapped in `Error({ cause })` before reaching `onError`. Lithono's built-in error handler already unwraps `error.cause instanceof Response`, so update only custom `app.onError()` handlers that inspect thrown non-`Error` values.
- **Node deployments (`adapter: node()` / `src/server.ts`):** Bump `@hono/node-server` to `^2.1.13` (older releases declare `peerDependencies.hono: "^4"`). Cloudflare Workers, Vercel, and Edge apps do not need `@hono/node-server` in their own `package.json`.
- **Optional `lithono/animate`:** Bump `animejs` to `^5.0.0`. `.duration`, `.iterationDuration`, and `.settlingDuration` are now read-only (use `.stretch(...)`), and `currentTime` returns whole milliseconds.
- **Optional `lithono/ui` / `uiSdk: true`:** Bump `@ui-sdk/core` and `@ui-sdk/web` to `0.1.0-beta.26`.
- **Cloudflare Workers:** `@hono/vite-dev-server` is no longer used by `lithono/vite`. The bundled `dist/server/index.js` contains no `node:*` or `@hono/node-server` imports; keep `compatibility_flags: ["nodejs_compat", "nodejs_als"]` in Wrangler to cover both `AsyncLocalStorage` and `@lit-labs/ssr-client`'s bare `"buffer"` import.
- **Unchanged / opt-in:** `lit` (`3.3.3`), `vite` (`>=8.2.0 <9`), `better-auth` (`^1.7.0`), and `prettier` (`^3.0.0`) remain compatible. Upgrading consumer apps to TypeScript `~6.0.3` or ESLint 10 is optional (if using ESLint 10 + `typescript-eslint@8.77` inside a monorepo, set `languageOptions.parserOptions.tsconfigRootDir: import.meta.dirname` in `eslint.config.js`).

## Recheck navigation assumptions

`hydrate = false` controls page hydration, not participation in the shared router. Older development notes describing reading pages as automatically bootstrap-free are superseded.

Use `data-lithono-native` for an intentional native navigation/submission path. Otherwise verify application-shell persistence, Back/Forward, query refreshes, focus, and scroll behavior.

## Preserve application data

Framework upgrades and application database migrations are different operations. The showcase uses numbered, transactional migrations; it does not require deleting the database to pick up new examples.

Back up durable data and test the actual migration path. The Chapter House receiving ledger is application schema, not a table automatically installed for every Lithono consumer.

## Useful repository checks

```shell
pnpm test:types
pnpm check
pnpm test:node
pnpm test:showcase
pnpm test:docs
pnpm build
pnpm test:package
```

The actual-app browser suites also cover the showcase. Development and production demo suites own the same port, so run those sequentially.

Package-consumer checks are particularly important: workspace aliases can hide missing exports or declaration problems that an external application will encounter.

## Test what the user relies on

For inventory, assert stock, receipts, ownership, and replay behavior. For documentation, assert server-rendered code, working copying, links, navigation identity, themes, and mobile layouts.

Provider test transports prove your handling of deterministic responses. They do not prove real payments, inbox delivery, or third-party service availability.
