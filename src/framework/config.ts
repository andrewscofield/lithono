import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfigFromFile, type ConfigEnv, type UserConfig } from 'vite';
import type { LithonoAdapter } from './adapters/index.ts';
import type {
  HistoryCacheConfig,
  InlinePolicy,
  PrefetchConfig,
  SpeculationRulesConfig,
  ViewTransitionsConfig,
} from './types.ts';
import type { UiSdkConfigOptions } from './ui-sdk.ts';
import type { WebMcpGlobalConfig } from './webmcp/types.ts';

export type {
  CloudflareAdapterOptions,
  CloudflareDevProxyOptions,
  EdgeAdapterOptions,
  LithonoAdapter,
  VercelAdapterOptions,
} from './adapters/index.ts';
export { buildCloudflareProxyOptions, node, cloudflare, vercel, edge } from './adapters/index.ts';
export {
  UI_SDK_ENTRIES,
  discoverUsedUiSdkEntries,
  resolveUiSdkTagEntry,
  uiSdkElements,
  type UiSdkConfigOptions,
  type UiSdkEntry,
} from './ui-sdk.ts';

export interface LithonoServerConfig {
  /** Dev server entry (defaults to 'src/index.ts') */
  entry?: string;
  /** Production SSR server runner entry (defaults to 'src/server.ts' for Node or 'src/index.ts' for edge adapters). */
  serverEntry?: string;
  /** Port for dev/prod server (defaults to 5173) */
  port?: number;
}

export interface LithonoConfig {
  /** Optional tag-to-registration catalog. Client imports are selected per route,
   * not eagerly loaded on every page. Ordinary component imports also work.
   */
  elements?: Record<string, ExternalElementConfig>;
  /** Automatically map `@ui-sdk/web` (`<ui-*>`) light-DOM components in `client-only` mode per route. */
  uiSdk?: boolean | UiSdkConfigOptions;
  /** Tag prefix for custom elements, e.g. 'lhc' */
  prefix?: string;
  /** Server entrypoints and runtime options */
  server?: LithonoServerConfig;
  /** Deployment target adapter (`node()`, `cloudflare()`, `vercel()`, or `edge()`). */
  adapter?: LithonoAdapter;
  /** `'hybrid'` (default): link shared/large sheets, inline small (< 4 KB) route sheets; `'styles'`: inline all; `'none'`: link all. */
  inline?: InlinePolicy;
  /** Enable View Transitions for client-side route navigations (and optionally cross-document navigations). */
  viewTransitions?: ViewTransitionsConfig;
  /** Enable in-memory Back/Forward route snapshot cache for instant scroll & state restoration on `popstate`. */
  historyCache?: HistoryCacheConfig;
  /** Enable opt-in SPA router prefetching (`'hover'` = debounced hover/focus + pointerdown; `'tap'` = pointerdown only). */
  prefetch?: PrefetchConfig;
  /** Emit progressive Chromium `<script type="speculationrules">` for safe internal GET link prefetching. */
  speculationRules?: SpeculationRulesConfig;
  /** Enable per-request HTTP logging middleware (defaults to `true` in development, `false` in production). */
  logging?: boolean;
  /** WebMCP agent integration defaults */
  webmcp?: WebMcpGlobalConfig;
  /** Custom options passed to Vite (or a function returning Vite config) */
  vite?: UserConfig | ((env: ConfigEnv) => UserConfig | Promise<UserConfig>);
}

export interface ExternalElementConfig {
  /** Package specifier, @/ source alias, or project-root-relative registration module. */
  import: string;
  /** SSR requires a server-safe module. Browser-only elements retain server fallback content. */
  mode: 'ssr' | 'client-only';
}

export type LithonoConfigFn = (env: ConfigEnv) => LithonoConfig | Promise<LithonoConfig>;
export type LithonoConfigExport = LithonoConfig | Promise<LithonoConfig> | LithonoConfigFn;

/**
 * Type-safe configuration helper for lithono.config.{ts,js}
 */
export function defineConfig(config: LithonoConfigExport): LithonoConfigExport {
  return config;
}

export const CONFIG_CANDIDATES = [
  'lithono.config.ts',
  'lithono.config.js',
  'lithono.config.mjs',
  'lithono.config.cjs',
] as const;

export function resolveConfigFilePath(root: string = process.cwd()): string | undefined {
  for (const candidate of CONFIG_CANDIDATES) {
    const fullPath = resolve(root, candidate);
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }
  return undefined;
}

export async function loadLithonoConfig(
  root: string = process.cwd(),
  env: ConfigEnv = { command: 'serve', mode: 'development' }
): Promise<LithonoConfig> {
  const configFile = resolveConfigFilePath(root);
  if (!configFile) {
    return {};
  }
  try {
    const loaded = await loadConfigFromFile(env, configFile, root);
    if (!loaded?.config) {
      return {};
    }
    const raw: unknown = loaded.config;
    if (typeof raw === 'function') {
      return (await (raw as (env: ConfigEnv) => unknown)(env)) as LithonoConfig;
    }
    return (await raw) as LithonoConfig;
  } catch (error) {
    throw new Error(`[lithono] Failed to load config from ${configFile}`, { cause: error });
  }
}
