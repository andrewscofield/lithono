# Lithono application

```sh
pnpm install
pnpm dev
```

Open http://localhost:5173. The page is server-rendered and the counter is progressively enhanced with Lit.

```sh
pnpm typecheck
pnpm check
pnpm lint
pnpm format:check
pnpm build
pnpm serve
```

Deploy `dist/client` and `dist/server` with runtime npm dependencies. The starter uses the Node adapter. Pages can return `defer()` or `streamValues()` from a loader to send the rendered shell before slower regions. The installed guide at `node_modules/lithono/dist/docs/rendering.md` shows HTML and structured-value regions and how to choose a batch wrapper. JavaScript and CSS output remain readable.

- `AGENTS.md`: conventions and guardrails for AI coding agents working in this app.
- `src/pages/page.html`: route markup.
- `src/components/starter-counter/starter-counter.ts`: ordinary Lit component.
- `src/assets/icons/*.svg`: standalone SVG icons rendered with `<lithono-icon name="..."></lithono-icon>`.
- `src/index.ts`: Hono/Lithono application.
- `src/server.ts`: Node listener and static assets.
- `lithono.config.ts`: configuration imported from `lithono/config`.

Add adjacent `page.ts` files for named loader/action exports and `page.css` for route styles. Generate components with `pnpm exec lithono generate my-element`.

Use `@/` for application imports: `@/lib/starter.ts` resolves to `src/lib/starter.ts`.
Lithono configures this alias for Vite in development and production; `tsconfig.json`
includes the matching mapping for TypeScript and editor navigation. The starter uses
the alias in both its server loader and browser component.

Native links and forms work without a client router. URL-state helpers are available from `lithono/url` and `lithono/client`. Authentication and animation integrations require their optional dependencies.
