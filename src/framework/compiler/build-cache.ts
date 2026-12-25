import type { CompiledHtml } from './html.ts';

export interface ComponentTagIndex {
  dirsByTag: Map<string, string[]>;
  duplicates: Array<{ tag: string; dirs: string[] }>;
}

export interface RootBuildCache {
  activeBuilds: number;
  tagIndex?: ComponentTagIndex;
  htmlOnlyByFile: Map<string, boolean>;
  compiledHtml: Map<string, CompiledHtml>;
  injectedTrio: Map<string, { code: string; map: object } | null>;
}

const cachesByRoot = new Map<string, RootBuildCache>();

function normalizeRoot(root: string): string {
  return root.replaceAll('\\', '/').replace(/\/+$/, '');
}

export function beginBuildCache(root: string): void {
  const key = normalizeRoot(root);
  const existing = cachesByRoot.get(key);
  if (existing) {
    existing.activeBuilds++;
    return;
  }
  cachesByRoot.set(key, {
    activeBuilds: 1,
    htmlOnlyByFile: new Map(),
    compiledHtml: new Map(),
    injectedTrio: new Map(),
  });
}

export function endBuildCache(root: string): void {
  const key = normalizeRoot(root);
  const existing = cachesByRoot.get(key);
  if (!existing) return;
  existing.activeBuilds--;
  if (existing.activeBuilds <= 0) {
    cachesByRoot.delete(key);
  }
}

export function clearBuildCache(root?: string): void {
  if (root === undefined) {
    cachesByRoot.clear();
    return;
  }
  cachesByRoot.delete(normalizeRoot(root));
}

export function getBuildCache(root: string): RootBuildCache | undefined {
  return cachesByRoot.get(normalizeRoot(root));
}
