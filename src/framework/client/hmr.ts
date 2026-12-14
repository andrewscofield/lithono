import { navigate } from './router.ts';

interface CssUpdateItem {
  href: string;
  css: string;
}

interface CssUpdatePayload {
  updates: CssUpdateItem[];
}

interface TemplateUpdatePayload {
  tag: string;
  moduleUrl: string;
}

interface ElementUpdatePayload {
  tag: string;
  moduleUrl: string;
}

interface SoftReloadPayload {
  reason?: string;
  tag?: string;
}

interface RenderedTemplateModule {
  render?: () => unknown;
  childTags?: string[];
  styleUpdates?: CssUpdateItem[];
}

type UpdatableElement = Element & {
  requestUpdate?: () => void;
};

type PatchedConstructor = CustomElementConstructor & {
  lithonoChildTags?: string[];
};

function queryAllDeep(root: Document | ShadowRoot, tagName: string): Element[] {
  const results: Element[] = [];
  const collect = (scope: Document | ShadowRoot): void => {
    for (const el of scope.querySelectorAll(tagName)) {
      results.push(el);
    }
    for (const el of scope.querySelectorAll('*')) {
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(root);
  return results;
}

function isMountedOutsidePage(tagName: string): boolean {
  const instances = queryAllDeep(document, tagName);
  return instances.some((el) => el.closest('[data-lithono-page]') === null);
}

function applyCssUpdates(updates: CssUpdateItem[]): string[] {
  const updatedHrefs: string[] = [];
  for (const { href, css } of updates) {
    const styleEl = [...document.head.querySelectorAll<HTMLStyleElement>('style[data-lithono-css-href]')].find(
      (el) => el.getAttribute('data-lithono-css-href') === href
    );
    if (styleEl) {
      if (styleEl.textContent !== css) {
        styleEl.textContent = css;
      }
      updatedHrefs.push(href);
      continue;
    }

    const linkEl = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find((el) => {
      const raw = el.getAttribute('href');
      if (!raw) return false;
      return raw.split('?')[0] === href;
    });
    if (linkEl) {
      linkEl.setAttribute('href', `${href}?t=${Date.now()}`);
      updatedHrefs.push(href);
      continue;
    }

    if (css.trim()) {
      const nextStyle = document.createElement('style');
      nextStyle.setAttribute('data-lithono-css', '');
      nextStyle.setAttribute('data-lithono-css-href', href);
      nextStyle.textContent = css;
      document.head.append(nextStyle);
      updatedHrefs.push(href);
    }
  }
  return updatedHrefs;
}

let softReloadInFlight: Promise<void> | null = null;
let softReloadQueued = false;

async function triggerSoftReload(payload: SoftReloadPayload = {}): Promise<void> {
  if (payload.tag && isMountedOutsidePage(payload.tag)) {
    console.info(`[lithono:hmr] full reload (<${payload.tag}> is mounted in layout shell)`);
    window.location.reload();
    return;
  }

  if (softReloadInFlight) {
    softReloadQueued = true;
    return;
  }

  softReloadInFlight = (async () => {
    try {
      await navigate(window.location.href, {
        replace: true,
        forceSwap: true,
        preserveScroll: true,
      });
      console.info(
        `[lithono:hmr] soft-refreshed route${payload.reason ? ` (${payload.reason})` : ''}`
      );
    } catch (error) {
      console.warn('[lithono:hmr] soft refresh failed, falling back to full reload', error);
      window.location.reload();
    } finally {
      softReloadInFlight = null;
      if (softReloadQueued) {
        softReloadQueued = false;
        void triggerSoftReload(payload);
      }
    }
  })();

  await softReloadInFlight;
}

if (import.meta.hot) {
  import.meta.hot.on('lithono:css-update', (payload: CssUpdatePayload) => {
    if (!payload?.updates?.length) return;
    const updated = applyCssUpdates(payload.updates);
    if (updated.length > 0) {
      console.info(`[lithono:hmr] updated CSS: ${updated.join(', ')}`);
    }
  });

  import.meta.hot.on('lithono:template-update', async (payload: TemplateUpdatePayload) => {
    try {
      const existing = customElements.get(payload.tag) as PatchedConstructor | undefined;
      if (!existing) return;

      const bust = payload.moduleUrl.includes('?') ? '&' : '?';
      const mod = (await import(
        /* @vite-ignore */ `${payload.moduleUrl}${bust}t=${Date.now()}`
      )) as RenderedTemplateModule;

      if (typeof mod.render === 'function') {
        existing.prototype.render = mod.render;
      }
      if (Array.isArray(mod.childTags)) {
        existing.lithonoChildTags = mod.childTags;
      }
      if (Array.isArray(mod.styleUpdates) && mod.styleUpdates.length > 0) {
        applyCssUpdates(mod.styleUpdates);
      }

      const instances = queryAllDeep(document, payload.tag);
      for (const el of instances) {
        (el as UpdatableElement).requestUpdate?.();
      }
      console.info(
        `[lithono:hmr] patched <${payload.tag}> template (${instances.length} ${instances.length === 1 ? 'instance' : 'instances'})`
      );
    } catch (error) {
      console.warn(`[lithono:hmr] template patch failed for <${payload.tag}>, refreshing route`, error);
      await triggerSoftReload({ tag: payload.tag, reason: `${payload.tag} template fallback` });
    }
  });

  import.meta.hot.on('lithono:element-update', async (payload: ElementUpdatePayload) => {
    try {
      const existing = customElements.get(payload.tag);
      if (!existing) return;

      const bust = payload.moduleUrl.includes('?') ? '&' : '?';
      await import(/* @vite-ignore */ `${payload.moduleUrl}${bust}t=${Date.now()}`);

      const instances = queryAllDeep(document, payload.tag);
      for (const el of instances) {
        (el as UpdatableElement).requestUpdate?.();
      }
      console.info(
        `[lithono:hmr] patched <${payload.tag}> (${instances.length} ${instances.length === 1 ? 'instance' : 'instances'})`
      );
    } catch (error) {
      console.warn(`[lithono:hmr] element patch failed for <${payload.tag}>, refreshing route`, error);
      await triggerSoftReload({ tag: payload.tag, reason: `${payload.tag} element fallback` });
    }
  });

  import.meta.hot.on('lithono:soft-reload', (payload: SoftReloadPayload) => {
    void triggerSoftReload(payload);
  });
}
