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

### `framework-ssr` — Closed-Loop Capacity (req/s) & Equal-Load P99 (ms)

| Workload | `lithono` (Bun) BEFORE → AFTER | Δ | `lithono-workerd` BEFORE → AFTER | Δ | `lithono-node` BEFORE → AFTER | Δ | Next.js 16.4.6 | SvelteKit 3.1.0 | Astro 7.4.8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Component page (`cards`) | 3,315.5 → **3,677.8** | +10.9% | 1,781.8 → **1,972.5** | +10.7% | 2,018.8 → **2,231.0** | +10.5% | 598.7 | 6,401.2 | 6,865.7 |
| Product grid (`products`) | 975.9 → **999.1** | +2.4% | 638.5 → **661.5** | +3.6% | 489.6 → **510.9** | +4.4% | 183.3 | 1,394.7 | 2,147.1 |
| 1,000-row table (`table`) | 97.8 → **119.6** | +22.3% | 88.5 → **104.6** | +18.2% | 62.1 → **77.3** | +24.5% | 30.0 | 245.6 | 271.5 |
| Airbnb landing (`airbnb-home`) | 436.4 → **455.2** | +4.3% | 379.5 → **397.2** | +4.7% | 259.9 → **290.1** | +11.6% | 178.1 | 342.3 | 1,730.1 |
| Nike catalog (`nike-catalog`) | 317.7 → **340.1** | +7.1% | 282.7 → **299.8** | +6.0% | 194.3 → **203.3** | +4.6% | 178.1 | 173.4 | 1,106.5 |
| GitHub PR (`github-pr`) | 70.5 → **75.2** | +6.7% | 67.7 → **68.8** | +1.6% | 42.5 → **42.9** | +0.9% | 42.0 | 46.1 | 237.5 |
| Sentry logs (`sentry-otel`) | 35.8 → **35.6** | −0.6% | 26.2 → **27.0** | +3.1% | 17.8 → **18.3** | +2.8% | 13.7 | 23.7 | 104.5 |
| ESPN game (`espn`) | 870.6 → **883.5** | +1.5% | 662.2 → **689.0** | +4.0% | 492.0 → **514.1** | +4.5% | 376.5 | 585.9 | 3,127.5 |

Equal-load scheduled-complete P99 (ms) for key improved workloads:
- `table`: `lithono` (Bun) `15.45` → **`11.61` ms**, `lithono-workerd` `16.73` → **`14.88` ms**, `lithono-node` `18.80` → **`17.75` ms** (vs Next.js `42.52` ms, SvelteKit `6.78` ms, Astro `5.85` ms).
- `airbnb-home`: `lithono` (Bun) `6.38` → **`5.80` ms**, `lithono-workerd` `6.18` → **`4.95` ms**, `lithono-node` `16.92` → **`13.51` ms** (vs Next.js `11.10` ms, SvelteKit `5.66` ms, Astro `2.75` ms).
- `nike-catalog`: `lithono` (Bun) `7.76` → **`6.65` ms**, `lithono-workerd` `6.20` → **`5.20` ms**, `lithono-node` `18.22` → **`17.49` ms** (vs Next.js `12.08` ms, SvelteKit `9.46` ms, Astro `3.06` ms).

### `streaming` — 96 Cards Across 8 Staggered Async Boundaries (5–90 ms)

| Rate | Engine | CPU / req (ms) | Scheduled P99 (ms) | Peak RSS (MiB) |
| ---: | --- | ---: | ---: | ---: |
| 20 rps | `lithono` (Bun) BEFORE / AFTER | 6.005 / 6.416 | 92.4 / 93.3 | 79.8 / 81.1 |
| 20 rps | `lithono-workerd` BEFORE / AFTER | 4.667 / 4.500 | 92.9 / 93.6 | 106.0 / 104.0 |
| 20 rps | React 19.2.4 | 5.764 | 93.4 | 76.8 |
| 20 rps | Marko | 2.388 | 90.9 | 60.8 |
| 50 rps | `lithono` (Bun) BEFORE / AFTER | 4.359 / 4.599 | 91.8 / 92.2 | 91.9 / 93.7 |
| 50 rps | `lithono-workerd` BEFORE / AFTER | 3.200 / 3.467 | 92.9 / 93.8 | 132.3 / 131.6 |
| 50 rps | React 19.2.4 | 4.528 | 92.8 | 85.5 |
| 50 rps | Marko | 1.867 | 91.1 | 67.4 |
| 100 rps | `lithono` (Bun) BEFORE / AFTER | 3.466 / 3.652 | 91.8 / 91.7 | 99.5 / 99.0 |
| 100 rps | `lithono-workerd` BEFORE / AFTER | 2.800 / 3.033 | 93.1 / 93.9 | 185.4 / 185.8 |
| 100 rps | React 19.2.4 | 4.046 | 93.5 | 85.2 |
| 100 rps | Marko | 1.367 | 91.1 | 74.2 |

### `cold-start` — Spawn to First Complete `/products` Response (5 starts + 1 warmup)

| Engine | BEFORE Median (ms) | BEFORE RSS (MiB) | AFTER Median (ms) | AFTER RSS (MiB) |
| --- | ---: | ---: | ---: | ---: |
| `lithono-workerd` (Cloudflare `workerd`) | 94.6 | 121.0 | 97.4 | 120.8 |
| `lithono` (Bun 1.4.2) | 116.4 | 102.0 | 120.0 | 100.0 |
| `lithono-node` (Node 22) | 174.1 | 120.4 | 182.7 | 120.5 |
| SvelteKit 3.1.0 | 38.7 | 54.0 | — | — |
| React 19.2.4 | 30.5 | 60.2 | — | — |
| Marko | 24.6 | 42.7 | — | — |

## Key Findings

1. **Disabling unconditional request logging paid off immediately** across `framework-ssr`: **+10.5% to +10.9%** on `cards`, **+18.2% to +24.5%** on `table`, and **+4.3% to +11.6%** on `airbnb-home` across Bun, `workerd`, and Node.
2. **Lithono outperforms Next.js 16.4.6 on all 8 SSR workloads and SvelteKit 3.1.0 on all 5 realistic showcase workloads**, on both Bun 1.4.2 and Cloudflare `workerd` (`airbnb-home`, `nike-catalog`, `github-pr`, `sentry-otel`, `espn`).
3. **Streaming is already competitive with React 19:** At 100 rps across 8 staggered async boundaries, both `lithono-workerd` (**2.80–3.03 ms CPU/req**) and `lithono` on Bun (**3.47–3.65 ms CPU/req**) use less CPU per request than React 19 `renderToReadableStream` (**4.05 ms CPU/req**) while delivering tight 91.7–93.9 ms P99 (near the 90 ms slowest-boundary floor).
4. **Next optimization targets revealed by the benchmarks:**
   - **Cold-start bundle size & eager route discovery:** `discover.ts` imports all route modules eagerly during startup (bringing the 5 large showcase datasets into `cold-start` even when hitting `/products`). Lazy route-module loading or dynamic `import()` per route in `discover.ts` would substantially cut cold-start latency and RSS.
   - **Table / tight-loop SSR throughput:** Core `table` (`119.6` rps vs SvelteKit `245.6` rps) highlights `@lit-labs/ssr` per-node marker/generator overhead on flat repetitive markup.
   - **`workerd` memory at 100 rps streaming:** `lithono-workerd` uses less CPU/req than Bun on streaming (`2.80` vs `3.47` ms), though its peak RSS rises to `185.4` MiB under 100 concurrent 90 ms streams.
