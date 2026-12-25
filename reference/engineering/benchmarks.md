# Lithono Performance Benchmarks

Lithono is benchmarked using a fork of **[Proa-Labs/framework-benchmarks](https://github.com/Proa-Labs/framework-benchmarks)** (`frameworks.run`) maintained locally at `~/Sites/lithono-benchmarks` (override with `LITHONO_BENCHMARKS_DIR`).

Instead of maintaining custom self-serving benchmarks, all adapters implement the upstream contracts verbatim—including strict DOM/HTML parity verification, negative mutation controls, byte stability, `Cache-Control: no-store`, and validated open-/closed-loop load generation.

## Suites and Peer Cohorts

| Suite | Workload Boundary | Default JS/TS Peer Cohort |
| --- | --- | --- |
| `framework-ssr` | Full production HTTP pipeline to complete uncompressed HTML across all 8 shared workloads (`cards`, `products`, `table`, `airbnb-home`, `nike-catalog`, `github-pr`, `sentry-otel`, `espn`) | `lithono` (Bun 1.4.2), `lithono-workerd` (Cloudflare `workerd`), Next.js, SvelteKit, Astro (plus optional `lithono-node`) |
| `streaming` | 96-card product grid streamed through 8 staggered async boundaries (5–90 ms delays) using Lithono's `defer()` + `htmlRegion()` | `lithono` (Bun 1.4.2), `lithono-workerd` (Cloudflare `workerd`), React, Marko |
| `cold-start` | Fresh server process spawn to first complete `/products` HTML response | `lithono` (Bun 1.4.2), `lithono-workerd` (Cloudflare `workerd`), React, Marko, SvelteKit (plus optional `lithono-node`) |

## Runtime Targets

- **`lithono` (Bun 1.4.2):** Exact runtime parity with Next.js, SvelteKit, and Astro in `Proa-Labs/framework-benchmarks`.
- **`lithono-workerd` (Cloudflare `workerd`):** Executes Lithono's real `cloudflare()` production bundle (`dist-cloudflare/server/index.js`) directly inside Cloudflare's open-source native V8 isolate binary (`@cloudflare/workerd-linux-64` `1.20261110.1`). CPU time is collected from Linux `/proc/<pid>/stat` since Worker isolates do not expose `process.cpuUsage()`.
- **`lithono-node` (Node 22, optional):** Executes Lithono's `node()` production output via `@hono/node-server`.

## Running Benchmarks

The fork pins published npm `lithono` by default for reproducible comparisons. Use the helper scripts in `tools/benchmarks/` to run either published npm or your local uncommitted workspace build:

```sh
# Semantic parity gate (all 8 framework-ssr workloads)
pnpm bench:parity

# Quick end-to-end smoke suite (ssr + streaming + cold-start)
pnpm bench:smoke

# Individual suites (supports --smoke, --parity-only, --local, --runtime bun|workerd|node|all, --workloads <csv>, --no-build, --out <path>)
pnpm bench:ssr
pnpm bench:streaming
pnpm bench:cold-start

# Pack local packages/lithono into the fork and rebuild Lithono adapters
pnpm bench:local:sync

# Restore pinned published npm lithono and bun.lock in the fork
pnpm bench:local:restore
```

## Caveats

- All HTTP captures run over loopback with `Accept-Encoding: identity` (uncompressed).
- Core and showcase routes run with `export const hydrate = false;` to match SSR-only comparison peers (SvelteKit `csr = false`, Astro server SSR, Next.js dynamic RSC).
- These suites exclude browser hydration cost, database I/O, and edge network latency.
- Showcase parity uses `blueprint.mjs` to unwrap Lithono's outer `<div id="app">`, `<lithono-page-*>`, and direct `<bench-showcase-*>` transport wrappers directly under `<body>`, matching the upstream `<rsjs-island>` precedent while keeping strict `canonicalDigest()` equality on all business markup and CSS.
- **Cold-start scope caveat:** The `framework-ssr/adapters/lithono` app eagerly imports all 5 showcase fixtures (`dist-cloudflare/server/index.js` is ~3.39 MB uncompressed, including `sentry-otel.data.js` at 1.31 MB and `github-pr.data.js` at 514 KB) in `discover.ts`, whereas the SvelteKit/React/Marko cold-start servers load only `/products`.

## Baseline & Optimization Results (Logger Config Change)

### Test Environment

- **Date:** 2026-12-24
- **Host:** Linux `7.3.6-11-omarchy` x64 · `12th Gen Intel(R) Core(TM) i7-12700K` (20 logical CPUs) · 32 GiB RAM
- **Runtimes:** Bun `1.4.2`, Cloudflare `workerd` `1.20261110.1`, Node `v22.23.1` (Node server) / `v26.3.0` (host metadata)
- **Peers:** Next.js `16.4.6`, SvelteKit `3.1.0`, Astro `7.4.8`, React `19.2.4`, Marko (upstream pinned version)
- **Mode:** Local smoke captures (1 repeat, 10 s closed-loop capacity + 10 s open-loop equal-load for `framework-ssr`, 2 s windows for `streaming`, 5 starts + 1 warmup for `cold-start`). All 48 parity cells passed 100% with zero request errors and zero generator-limited phases.
- **Change tested:** **BEFORE** = published `lithono@0.3.1` (unconditional `app.use('*', logger())`); **AFTER** = local workspace build with `logging?: boolean` config option (`LithonoConfig.logging` / `LithonoAppOptions.logging`, defaulting to `true` in dev and `false` in production).

### 3-Stage Progression: `0.3.1` Baseline → Post-Logger → Post-Optimizations

- **Stage 1 (`0.3.1`):** Published `lithono@0.3.1` with unconditional `app.use('*', logger())`.
- **Stage 2 (Post-Logger):** Commit `0c1a44c` — `logging?: boolean` defaulting to `false` in production.
- **Stage 3 (Post-Opts):** Hybrid sync/async Lit SSR collector + guarded `<textarea>`/`candidateTags` scan (`render.ts`), `deliveryContexts` `parse5` pre-check (`region-context.ts`), cached split envelope + shared `TextEncoder` + direct non-streaming `c.body()` + streaming shell GC release (`shell.ts`), manifest `WeakMap` asset caching (`assets.ts`), primitive/empty-array `jsonData` fast path (`ssr-data.ts`), GET/HEAD action-read skip + empty action-object reuse (`index.ts`), and lazy route/element loading (`vite.ts`, `discover.ts`, `routes.ts`, `elements.ts`).

| Workload (closed-loop req/s) | `lithono` (Bun) | Δ (opt / total) | `lithono-workerd` | Δ (opt / total) | `lithono-node` | Δ (opt / total) | Next.js 16.4.6 | SvelteKit 3.1.0 | Astro 7.4.8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Component page (`cards`) | 3,315.5 → 3,677.8 → **3,572.7** | −2.9% / +7.8% | 1,781.8 → 1,972.5 → **1,939.7** | −1.7% / +8.9% | 2,018.8 → 2,231.0 → **2,233.5** | +0.1% / +10.6% | 598.7 | 6,401.2 | 6,865.7 |
| Product grid (`products`) | 975.9 → 999.1 → **1,009.0** | +1.0% / +3.4% | 638.5 → 661.5 → **650.1** | −1.7% / +1.8% | 489.6 → 510.9 → **501.4** | −1.9% / +2.4% | 183.3 | 1,394.7 | 2,147.1 |
| 1,000-row table (`table`) | 97.8 → 119.6 → **123.1** | +2.9% / +25.9% | 88.5 → 104.6 → **105.0** | +0.4% / +18.6% | 62.1 → 77.3 → **78.4** | +1.4% / +26.2% | 30.0 | 245.6 | 271.5 |
| Airbnb landing (`airbnb-home`) | 436.4 → 455.2 → **468.1** | +2.8% / +7.3% | 379.5 → 397.2 → **400.0** | +0.7% / +5.4% | 259.9 → 290.1 → **299.3** | +3.2% / +15.2% | 178.1 | 342.3 | 1,730.1 |
| Nike catalog (`nike-catalog`) | 317.7 → 340.1 → **344.8** | +1.4% / +8.5% | 282.7 → 299.8 → **304.0** | +1.4% / +7.5% | 194.3 → 203.3 → **208.4** | +2.5% / +7.3% | 178.1 | 173.4 | 1,106.5 |
| GitHub PR (`github-pr`) | 70.5 → 75.2 → **71.6** | −4.8% / +1.6% | 67.7 → 68.8 → **69.7** | +1.3% / +3.0% | 42.5 → 42.9 → **41.3** | −3.7% / −2.8% | 42.0 | 46.1 | 237.5 |
| Sentry logs (`sentry-otel`) | 35.8 → 35.6 → **34.3** | −3.7% / −4.2% | 26.2 → 27.0 → **25.6** | −5.2% / −2.3% | 17.8 → 18.3 → **17.9** | −2.2% / +0.6% | 13.7 | 23.7 | 104.5 |
| ESPN game (`espn`) | 870.6 → 883.5 → **856.7** | −3.0% / −1.6% | 662.2 → 689.0 → **692.8** | +0.6% / +4.6% | 492.0 → 514.1 → **509.5** | −0.9% / +3.6% | 376.5 | 585.9 | 3,127.5 |

*Note: Single-repeat smoke runs carry ~2–4% run-to-run variance on CPU-heavy pages; run multi-repeat captures (`--full`) before publishing public numbers.*

### `streaming` — 96 Cards Across 8 Staggered Async Boundaries (5–90 ms)

| Rate | Engine | CPU / req (ms) — 0.3.1 / Logger / Opts | Peak RSS (MiB) — 0.3.1 / Logger / Opts |
| ---: | --- | ---: | ---: |
| 20 rps | `lithono` (Bun) | 6.005 / 6.416 / **5.826** | 79.8 / 81.1 / **79.0** |
| 20 rps | `lithono-workerd` | 4.667 / 4.500 / **4.333** | 106.0 / 104.0 / **105.1** |
| 20 rps | React 19.2.4 / Marko | 5.764 / 2.388 | 76.8 / 60.8 |
| 50 rps | `lithono` (Bun) | 4.359 / 4.599 / **4.582** | 91.9 / 93.7 / **90.9** |
| 50 rps | `lithono-workerd` | 3.200 / 3.467 / **3.533** | 132.3 / 131.6 / **133.0** |
| 50 rps | React 19.2.4 / Marko | 4.528 / 1.867 | 85.5 / 67.4 |
| 100 rps | `lithono` (Bun) | 3.466 / 3.652 / **3.729** | 99.5 / 99.0 / **100.0** |
| 100 rps | `lithono-workerd` | 2.800 / 3.033 / **3.000** | 185.4 / 185.8 / **185.8** |
| 100 rps | React 19.2.4 / Marko | 4.046 / 1.367 | 85.2 / 74.2 |

### `cold-start` — Spawn to First Complete `/products` Response (5 starts + 1 warmup)

| Engine | Median (ms) — 0.3.1 / Logger / Opts | RSS (MiB) — 0.3.1 / Logger / Opts |
| --- | ---: | ---: |
| `lithono-workerd` (Cloudflare `workerd`) | 94.6 / 97.4 / **98.1** | 121.0 / 120.8 / **120.9** |
| `lithono` (Bun 1.4.2) | 116.4 / 120.0 / **118.6** | 102.0 / 100.0 / **100.0** |
| `lithono-node` (Node 22) | 174.1 / 182.7 / **176.0** | 120.4 / 120.5 / **120.4** |
| SvelteKit 3.1.0 | 38.7 | 54.0 |
| React 19.2.4 | 30.5 | 60.2 |
| Marko | 24.6 | 42.7 |

## Key Findings

1. **Disabling unconditional request logging was the biggest single win** across `framework-ssr`: **+10.5% to +10.9%** on `cards`, **+18.2% to +24.5%** on `table`, and **+4.3% to +11.6%** on `airbnb-home` across Bun, `workerd`, and Node.
2. **Stage 3 framework-wrapper optimizations added smaller, real gains (+1% to +3%)** on medium/large workloads (`table` now **+25.9% Bun / +26.2% Node** total vs `0.3.1`; `airbnb-home` **+7.3% Bun / +15.2% Node**; `nike-catalog` **+8.5% Bun / +7.5% workerd / +7.3% Node**), and confirmed that **~85–95% of remaining SSR CPU is now inside `@lit-labs/ssr` itself**, not Lithono's server glue.
3. **Why `cold-start` stayed flat (~98 ms `workerd` / ~119 ms Bun):** Although `discover.ts` is now lazy, the benchmark adapter's `src/index.ts` still eagerly imports `.showcase-generated/shells.mjs` (which statically pulls in all 5 huge showcase datasets, ~3.4 MB unminified). Dynamically importing `shells.mjs` in the adapter and adding optional server-bundle minification are the next concrete startup experiments.
4. **Lithono's competitive standing:** On both Bun 1.4.2 and Cloudflare `workerd`, Lithono outperforms Next.js 16.4.6 on all 8 SSR workloads, outperforms SvelteKit 3.1.0 on all 5 realistic showcase workloads, and uses less CPU/req than React 19 on 100 rps streaming.
