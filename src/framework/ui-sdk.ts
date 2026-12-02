import type { ExternalElementConfig } from './config.ts';

export const UI_SDK_ENTRIES = [
  'accordion',
  'alert-dialog',
  'autocomplete',
  'avatar',
  'button',
  'calendar',
  'carousel',
  'checkbox',
  'collapsible',
  'color-picker',
  'combobox',
  'command',
  'date-input',
  'date-picker',
  'dialog',
  'drawer',
  'field',
  'file-input',
  'hover-card',
  'image-cropper',
  'input',
  'label',
  'listbox',
  'menu',
  'menubar',
  'meter',
  'navigation-menu',
  'number-input',
  'otp-input',
  'overlays',
  'pagination',
  'password-input',
  'popover',
  'preferences',
  'progress',
  'radio',
  'rating',
  'resizable',
  'scroll-area',
  'segmented-control',
  'select',
  'separator',
  'slider',
  'switch',
  'tabs',
  'textarea',
  'time-input',
  'timeline',
  'toast',
  'toggle',
  'token-input',
  'toolbar',
  'tooltip',
  'tree',
  'trigger-menu',
  'waterfall',
] as const;

export type UiSdkEntry = (typeof UI_SDK_ENTRIES)[number];

export interface UiSdkConfigOptions {
  /** Restrict auto-mapped `@ui-sdk/web` components to specific entries (defaults to all entries). */
  entries?: readonly string[];
}

export interface UiSdkCemAttribute {
  name?: string;
  description?: string;
  default?: string;
  type?: { text?: string };
}

export interface UiSdkCemDeclaration {
  tagName?: string;
  name?: string;
  description?: string;
  attributes?: UiSdkCemAttribute[];
  entry: string;
}

const FALLBACK_UI_SDK_TAGS: readonly string[] = [
  'ui-accordion',
  'ui-accordion-item',
  'ui-accordion-header',
  'ui-accordion-trigger',
  'ui-accordion-panel',
  'ui-alert-dialog',
  'ui-alert-dialog-trigger',
  'ui-alert-dialog-close',
  'ui-alert-dialog-content',
  'ui-alert-dialog-title',
  'ui-alert-dialog-description',
  'ui-autocomplete',
  'ui-autocomplete-input',
  'ui-autocomplete-content',
  'ui-autocomplete-list',
  'ui-autocomplete-item',
  'ui-avatar',
  'ui-avatar-image',
  'ui-avatar-fallback',
  'ui-button',
  'ui-calendar',
  'ui-carousel',
  'ui-checkbox',
  'ui-checkbox-group',
  'ui-collapsible',
  'ui-collapsible-trigger',
  'ui-collapsible-panel',
  'ui-color-picker',
  'ui-combobox',
  'ui-combobox-input',
  'ui-combobox-trigger',
  'ui-combobox-content',
  'ui-combobox-list',
  'ui-combobox-item',
  'ui-command',
  'ui-command-input',
  'ui-command-list',
  'ui-command-item',
  'ui-date-input',
  'ui-date-picker',
  'ui-dialog',
  'ui-dialog-trigger',
  'ui-dialog-close',
  'ui-dialog-backdrop',
  'ui-dialog-content',
  'ui-dialog-title',
  'ui-dialog-description',
  'ui-drawer',
  'ui-drawer-trigger',
  'ui-drawer-close',
  'ui-drawer-content',
  'ui-field',
  'ui-field-label',
  'ui-field-description',
  'ui-field-error',
  'ui-file-input',
  'ui-hover-card',
  'ui-image-cropper',
  'ui-input',
  'ui-input-group',
  'ui-input-clear',
  'ui-label',
  'ui-listbox',
  'ui-listbox-item',
  'ui-menu',
  'ui-menu-trigger',
  'ui-menu-content',
  'ui-menu-item',
  'ui-menubar',
  'ui-meter',
  'ui-navigation-menu',
  'ui-number-input',
  'ui-otp-input',
  'ui-overlay-host',
  'ui-pagination',
  'ui-password-input',
  'ui-popover',
  'ui-popover-trigger',
  'ui-popover-content',
  'ui-preferences',
  'ui-progress',
  'ui-radio',
  'ui-radio-group',
  'ui-rating',
  'ui-resizable',
  'ui-scroll-area',
  'ui-segmented-control',
  'ui-select',
  'ui-select-trigger',
  'ui-select-content',
  'ui-select-item',
  'ui-separator',
  'ui-slider',
  'ui-switch',
  'ui-tabs',
  'ui-tabs-list',
  'ui-tabs-tab',
  'ui-tabs-panel',
  'ui-textarea',
  'ui-time-input',
  'ui-timeline',
  'ui-toast',
  'ui-toast-region',
  'ui-toggle',
  'ui-token-input',
  'ui-toolbar',
  'ui-tooltip',
  'ui-tooltip-trigger',
  'ui-tooltip-content',
  'ui-tree',
  'ui-trigger-menu',
  'ui-waterfall',
];

/**
 * Matches `@ui-sdk/web`'s longest-entry heuristic (`entryOf` in `autoload.ts`)
 * to map any `<ui-*>` element tag to its `@ui-sdk/web/<entry>` module.
 */
export function resolveUiSdkTagEntry(
  tag: string,
  entries: readonly string[] = UI_SDK_ENTRIES
): string | undefined {
  if (!tag.startsWith('ui-')) return undefined;
  let match: string | undefined;
  for (const entry of entries) {
    const named = [entry, entry.replace(/s$/, '')].some(
      (stem) => tag === `ui-${stem}` || tag.startsWith(`ui-${stem}-`)
    );
    if (named && entry.length > (match?.length ?? 0)) {
      match = entry;
    }
  }
  return match;
}

/**
 * Reads `@ui-sdk/web/custom-elements.json` from `root` (when installed) and returns
 * its custom-element declarations paired with their `@ui-sdk/web/<entry>` subpath.
 */
export function loadUiSdkCustomElementsManifest(
  root = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '/'
): UiSdkCemDeclaration[] {
  const getBuiltin = (
    globalThis as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    }
  ).process?.getBuiltinModule;
  const fs = getBuiltin?.('node:fs') as { readFileSync(file: string, enc: 'utf8'): string } | undefined;
  const path = getBuiltin?.('node:path') as { join(...parts: string[]): string } | undefined;
  const moduleApi = getBuiltin?.('node:module') as {
    createRequire(url: string): NodeRequire;
  } | undefined;
  if (!fs || !path || !moduleApi) return [];

  try {
    const req = moduleApi.createRequire(path.join(root, 'package.json'));
    const cemPath = req.resolve('@ui-sdk/web/custom-elements.json');
    const raw = JSON.parse(fs.readFileSync(cemPath, 'utf8')) as {
      modules?: Array<{
        path?: string;
        declarations?: Array<{
          tagName?: string;
          name?: string;
          description?: string;
          attributes?: UiSdkCemAttribute[];
        }>;
      }>;
    };
    const declarations: UiSdkCemDeclaration[] = [];
    for (const mod of raw.modules ?? []) {
      const modPath = mod.path ?? '';
      const entry = modPath
        .replace(/^dist\/entries\//, '')
        .replace(/^src\/entries\//, '')
        .replace(/\.(js|ts)$/, '');
      for (const decl of mod.declarations ?? []) {
        if (!decl.tagName) continue;
        const resolvedEntry =
          (UI_SDK_ENTRIES as readonly string[]).includes(entry)
            ? entry
            : resolveUiSdkTagEntry(decl.tagName);
        if (!resolvedEntry) continue;
        declarations.push({
          ...decl,
          entry: resolvedEntry,
        });
      }
    }
    return declarations;
  } catch {
    return [];
  }
}

/**
 * Returns an `elements` catalog object mapping `@ui-sdk/web` tags (`<ui-*>`)
 * to `@ui-sdk/web/<entry>` in `client-only` mode for lazy per-route loading.
 */
export function uiSdkElements(
  options: UiSdkConfigOptions = {},
  root?: string
): Record<string, ExternalElementConfig> {
  const allowedEntries = options.entries ? new Set(options.entries) : undefined;
  const entries = options.entries ?? UI_SDK_ENTRIES;
  const elements: Record<string, ExternalElementConfig> = {};

  for (const decl of loadUiSdkCustomElementsManifest(root)) {
    if (!decl.tagName) continue;
    if (allowedEntries && !allowedEntries.has(decl.entry)) continue;
    elements[decl.tagName] = {
      import: `@ui-sdk/web/${decl.entry}`,
      mode: 'client-only',
    };
  }

  for (const tag of FALLBACK_UI_SDK_TAGS) {
    if (elements[tag]) continue;
    const entry = resolveUiSdkTagEntry(tag, entries);
    if (!entry) continue;
    if (allowedEntries && !allowedEntries.has(entry)) continue;
    elements[tag] = {
      import: `@ui-sdk/web/${entry}`,
      mode: 'client-only',
    };
  }

  return elements;
}
