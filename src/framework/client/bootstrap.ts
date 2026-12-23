import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { elementModules } from 'virtual:lithono-elements';
import { attachContextRoot } from './context.ts';
import { getLithonoData, currentStateRequest, isStateRequestCurrent, stateSignal } from './data.ts';
import { observeMappedElements } from './late-elements.ts';
import { startRouter } from './router.ts';
import { observeDocumentFrames } from './regions.ts';
type BootHost = Element & { applyBootData?: () => void; updateComplete?: Promise<unknown> };

function boot() {
  attachContextRoot();

  const waiting = new WeakMap<Element, Promise<void>>();
  const streamedTags = new Set<string>();
  const loaded = new Set<string>();
  const observed = new WeakSet<Document | ShadowRoot>();
  function releaseHost(el: Element): Promise<void> {
    const existing = waiting.get(el);
    if (existing) return existing;
    const pending = (async () => {
      if (!el.isConnected) return;
      const data = getLithonoData();
      const scheduled = new Set(data.hydrationTags ?? [...(data.hydrate ? [data.pageTag] : []), ...data.layoutTags]);
      // A child's non-attribute properties are supplied by its owning template.
      // Release ancestors first; unrelated siblings still import independently.
      let parent = el.parentElement;
      while (parent) {
        if ((parent.hasAttribute('defer-hydration') || waiting.has(parent))
            && (scheduled.has(parent.localName) || streamedTags.has(parent.localName) || customElements.get(parent.localName))) {
          await releaseHost(parent);
          break;
        }
        parent = parent.parentElement;
      }
      if (!el.isConnected) return;
      await customElements.whenDefined(el.localName);
      if (!el.isConnected) return;
      const currentData = getLithonoData();
      if (el.localName === currentData.pageTag || el.hasAttribute('data-lithono-layout-id')) {
        (el as BootHost).applyBootData?.();
      }
      el.removeAttribute('defer-hydration');
      await (el as BootHost).updateComplete;
      if (el.isConnected && el.shadowRoot) release(el.shadowRoot);
    })();
    waiting.set(el, pending);
    return pending;
  }
  function releaseElement(el: Element) {
    if (!el.isConnected) return;
    if (el.shadowRoot) release(el.shadowRoot);
    if (!el.hasAttribute('defer-hydration') || waiting.has(el)) return;
    void releaseHost(el).catch(error => console.error(`Lithono: failed to hydrate ${el.localName}`, error));
  }
  function release(root: Document | ShadowRoot | Element) {
    if (!(root instanceof Element) && !observed.has(root)) {
      observed.add(root);
      observeMappedElements(root, elementModules, loaded, () => release(document));
    }
    if (root instanceof Element) releaseElement(root);
    for (const el of root.querySelectorAll('*')) releaseElement(el);
  }
  document.addEventListener('lithono:region', event => {
    const { roots } = (event as CustomEvent<{ roots?: Element[] }>).detail;
    if (!roots) return;
    const manifest = roots.find(el => el.matches('template[data-lithono-modules]'));
    const modules: Record<string, string> = JSON.parse(manifest?.getAttribute('data-lithono-modules') ?? '{}');
    for (const [tag, id] of Object.entries(modules)) {
      streamedTags.add(tag);
      void elementModules[id]?.().catch(console.error);
    }
    for (const el of roots) release(el);
  });
  return () => {
    release(document);
    for (const id of new Set(getLithonoData().elements)) {
      const load = elementModules[id];
      if (!load) {
        console.error(`Lithono: no client element loader for ${id}`);
        continue;
      }
      void Promise.resolve().then(load).then(() => release(document)).catch((error) => {
        console.error(`Lithono: failed to load client element module ${id}`, error);
      });
    }
  };
}

const enhance = boot();
const initial = getLithonoData().streamId;
if (initial) {
  const request = currentStateRequest();
  observeDocumentFrames(id => id === initial && isStateRequestCurrent(request));
  stateSignal().addEventListener('abort', () => {
    if (document.readyState === 'loading') window.stop();
  }, { once: true });
}
enhance();
startRouter(enhance);
