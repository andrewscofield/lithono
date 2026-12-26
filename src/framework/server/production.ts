/** Replaced by the Vite plugin; this fallback is only for direct Node unit tests. */
export const productionDocument: {
  envelope?: string;
  inline?: import('../types.ts').InlinePolicy;
  viewTransitions?: import('../types.ts').ViewTransitionsConfig;
  historyCache?: import('../types.ts').HistoryCacheConfig;
  prefetch?: import('../types.ts').PrefetchConfig;
  speculationRules?: import('../types.ts').SpeculationRulesConfig;
  logging?: boolean;
  buildId?: string;
  manifest: Record<
    string,
    { file: string; src?: string; name?: string; imports?: string[]; css?: string[] }
  >;
  styles: Record<string, { href: string; text: string } | string>;
  styleAliases?: Record<string, string>;
} = { manifest: {}, styles: {} };

export function resolveProductionStyle(key: string): { href: string; text: string } | undefined {
  const canonical = productionDocument.styleAliases?.[key] ?? key;
  const entry = productionDocument.styles[canonical] ?? productionDocument.styles[key];
  if (entry === undefined) return undefined;
  if (typeof entry === 'string') {
    return { href: canonical, text: entry };
  }
  return entry;
}
