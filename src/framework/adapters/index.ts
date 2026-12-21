import { resolve } from 'node:path';
import type { EnvironmentOptions, Plugin, UserConfig } from 'vite';

export interface CloudflareDevProxyOptions {
  /** Path to wrangler config file (e.g. 'wrangler.local.jsonc'). */
  configPath?: string;
  /** Environment name from wrangler config. */
  environment?: string;
  /** Local persistence path or boolean. */
  persist?: boolean | { path: string };
  /** Paths to `.env` files to load environment variables from. */
  envFiles?: string[];
  /** Whether remote bindings should be enabled in `getPlatformProxy()` (defaults to Wrangler's default `true`). */
  remoteBindings?: boolean;
}

export function buildCloudflareProxyOptions(
  root: string,
  devProxy: boolean | CloudflareDevProxyOptions
): Record<string, unknown> {
  const rawOpts = typeof devProxy === 'object' ? devProxy : {};

  return {
    ...(rawOpts.configPath
      ? { configPath: resolve(root, rawOpts.configPath) }
      : {}),
    ...(rawOpts.environment ? { environment: rawOpts.environment } : {}),
    ...(rawOpts.persist !== undefined ? { persist: rawOpts.persist } : {}),
    ...(rawOpts.envFiles ? { envFiles: rawOpts.envFiles } : {}),
    ...(rawOpts.remoteBindings !== undefined
      ? { remoteBindings: rawOpts.remoteBindings }
      : {}),
  };
}

export interface LithonoAdapter {
  name: string;
  bundleServer?: boolean;
  defaultEntry?: string;
  vitePlugins?: Plugin[];
  ssrResolve?: EnvironmentOptions['resolve'];
  /** Optional Cloudflare Wrangler local dev proxy configuration (`vite dev`). */
  devProxy?: boolean | CloudflareDevProxyOptions;
  apply?(config: UserConfig): UserConfig;
}

export interface CloudflareAdapterOptions {
  /** Emit a dist/wrangler.json configuration file on build (default: true) */
  wranglerConfig?: boolean;
  /** Worker name for generated wrangler.json (default: 'lithono-app') */
  name?: string;
  /** Compatibility date for generated wrangler.json (default: '2026-01-01') */
  compatibilityDate?: string;
  /** Enable Wrangler getPlatformProxy() in `vite dev` for D1/KV/Queue bindings (default: true when wrangler is installed). */
  devProxy?: boolean | CloudflareDevProxyOptions;
}

export interface VercelAdapterOptions {
  /** Target Vercel runtime (default: 'edge') */
  runtime?: 'edge' | 'nodejs';
}

export interface EdgeAdapterOptions {
  /** Output entry filename inside dist/server (default: 'index.js') */
  outFile?: string;
}

const SUPPORTED_ADAPTERS = new Set(['node', 'cloudflare', 'vercel', 'edge']);

const EDGE_SSR_RESOLVE: EnvironmentOptions['resolve'] = {
  noExternal: true,
  conditions: ['node', 'import', 'module', 'default'],
  externalConditions: ['node'],
};

export function applyAdapter(config: UserConfig, adapter: LithonoAdapter): UserConfig {
  if (!SUPPORTED_ADAPTERS.has(adapter.name)) {
    throw new Error(
      `Lithono: adapter ${adapter.name} is experimental and unsupported; use node(), cloudflare(), vercel(), or edge()`
    );
  }
  if (!adapter.apply) return config;
  return adapter.apply(config);
}

export function node(): LithonoAdapter {
  return { name: 'node', bundleServer: false };
}

export function cloudflare(options: CloudflareAdapterOptions = {}): LithonoAdapter {
  const emitWrangler = options.wranglerConfig ?? true;
  const workerName = options.name ?? 'lithono-app';
  const compatibilityDate = options.compatibilityDate ?? '2026-01-01';
  return {
    name: 'cloudflare',
    bundleServer: true,
    defaultEntry: 'src/index.ts',
    ssrResolve: EDGE_SSR_RESOLVE,
    devProxy: options.devProxy ?? true,
    vitePlugins: emitWrangler
      ? [
          {
            name: 'lithono-cloudflare-adapter',
            writeBundle(output) {
              if (this.environment?.name !== 'ssr' || !output.dir) return;
              const getBuiltin = (
                globalThis as {
                  process?: {
                    getBuiltinModule?: (id: string) => Record<string, (...args: unknown[]) => unknown> | undefined;
                  };
                }
              ).process?.getBuiltinModule;
              const fs = getBuiltin?.('node:fs');
              const path = getBuiltin?.('node:path');
              if (!fs?.writeFileSync || !path?.resolve) return;
              const wranglerPath = path.resolve(output.dir, '..', 'wrangler.json') as string;
              const wrangler = {
                name: workerName,
                main: './server/index.js',
                compatibility_date: compatibilityDate,
                compatibility_flags: ['nodejs_als'],
                assets: {
                  directory: './client',
                  binding: 'ASSETS',
                },
              };
              fs.writeFileSync(wranglerPath, `${JSON.stringify(wrangler, null, 2)}\n`);
            },
          },
        ]
      : undefined,
  };
}

export function vercel(options: VercelAdapterOptions = {}): LithonoAdapter {
  const runtime = options.runtime ?? 'edge';
  return {
    name: 'vercel',
    bundleServer: true,
    defaultEntry: 'src/index.ts',
    ssrResolve: EDGE_SSR_RESOLVE,
    vitePlugins: [
      {
        name: 'lithono-vercel-adapter',
        writeBundle(output) {
          if (this.environment?.name !== 'ssr' || !output.dir) return;
          const getBuiltin = (
            globalThis as {
              process?: {
                getBuiltinModule?: (id: string) => Record<string, (...args: unknown[]) => unknown> | undefined;
              };
            }
          ).process?.getBuiltinModule;
          const fs = getBuiltin?.('node:fs');
          const path = getBuiltin?.('node:path');
          if (!fs?.writeFileSync || !path?.resolve) return;
          const metaPath = path.resolve(output.dir, 'vercel-runtime.json') as string;
          fs.writeFileSync(metaPath, `${JSON.stringify({ runtime, entry: './index.js' }, null, 2)}\n`);
        },
      },
    ],
  };
}

export function edge(_options: EdgeAdapterOptions = {}): LithonoAdapter {
  return {
    name: 'edge',
    bundleServer: true,
    defaultEntry: 'src/index.ts',
    ssrResolve: EDGE_SSR_RESOLVE,
  };
}
