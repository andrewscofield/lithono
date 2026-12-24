---
title: Installation
description: Create a new Lithono application from npm, or build and test local workspace packages.
section: Get started
---

Lithono is published on npm as `lithono` and `create-lithono`. Start a fresh application with `create-lithono`, or install `lithono` into an existing project.

## Requirements

- Node.js **22.13 or later**; the default server target is Node (with optional `cloudflare()`, `vercel()`, and `edge()` adapters in `lithono/config`).
- pnpm **10 or later**. This repository records its exact pnpm version in `package.json`.
- Basic TypeScript, HTML, and CSS knowledge.

The starter pins Lit to its tested version (`3.3.3`). Preserve that version when upgrading: light-DOM hydration compatibility is tested against specific Lit builds.

## Create a new application

Scaffold a new project from npm:

```shell
pnpm create lithono my-bookshop
cd my-bookshop
pnpm install
pnpm dev
```

Open the URL printed by Vite, normally `http://localhost:5173`. The starter includes a server-rendered welcome page and an interactive counter.

To add Lithono to an existing project instead:

```shell
pnpm add lithono lit hono
```

Lit, Hono, and Vite (`>=8.2.0 <9`) are required peers.

Application imports use `@/` for the source root—for example, `@/lib/starter.ts` refers to `src/lib/starter.ts`. Both Vite and TypeScript are configured by the framework/starter. See [project structure](/docs/project-structure#import-from-your-source-root) for the details.

## Check the generated project

```shell
pnpm typecheck
pnpm check
pnpm build
pnpm serve
```

`typecheck` checks TypeScript modules. `check` checks Lithono templates and component conventions. `build` emits the application. `serve` runs the production Node entry point.

For framework contributors, `pnpm test:package` performs a separate packed-consumer check, including declarations, starter generation, SSR, and browser hydration.

## Framework versus showcase dependencies

The repository's root application includes authentication, SQLite examples, maps, and provider integrations. Those are example-application choices. A generated application does not require the showcase database, Stripe, Resend, or its environment file.

Continue with [your first page](/docs/first-page), then use [project structure](/docs/project-structure) to understand where the files belong.

For a complete database/authentication workflow, follow [the connected Chapter House tutorial](/docs/tutorial-bookstore). Its checkpoint generator builds on the starter and supplies all chapter files and dependencies.

## Build the distribution

For framework contributors testing unpublished local changes from a checkout of the Lithono repository, build and pack both workspace packages into `artifacts/`:

```shell
pnpm install
pnpm build:packages
mkdir -p artifacts
pnpm --filter lithono pack --pack-destination "$PWD/artifacts"
pnpm --filter create-lithono pack --pack-destination "$PWD/artifacts"
```

The commands produce two `.tgz` package files in `artifacts/`. One contains the framework, CLI, and declarations; the other contains the starter generator. `$PWD` is your current checkout directory; using it keeps the output location consistent when pnpm runs each workspace package's pack command.

To test those local tarballs in a sibling application:

```shell
pnpm dlx ./artifacts/create-lithono-0.1.0.tgz ../my-bookshop
pnpm --dir ../my-bookshop add "$PWD/artifacts/lithono-0.1.0.tgz"
```

For an existing Lithono application, run `pnpm add /absolute/path/to/artifacts/lithono-0.1.0.tgz` from the application directory, then rebuild it. See the [streaming guide](/docs/rendering) for a page that delivers both HTML and structured data.
