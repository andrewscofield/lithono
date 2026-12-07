import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { lithono } from '../src/framework/vite.ts';
import { resolveUiSdkTagEntry, uiSdkElements } from '../src/framework/ui-sdk.ts';
import {
  UiPrimitiveController,
  defineChoicePrimitive,
  defineDisclosurePrimitive,
  defineTabsPrimitive,
  defineTogglePrimitive,
} from '../src/framework/ui/index.ts';
import { compileHtml } from '../src/framework/compiler/html.ts';
import { buildElementRegistry, registerServerElements } from '../src/framework/server/elements.ts';
import { tagFromModuleId, isClientOnlyModule } from '../src/framework/element-id.ts';

test('explicit client-only mapping overrides inferred SSR ownership and is never imported on server', async () => {
  let loads = 0;
  const registry = buildElementRegistry({
    '/src/components/external-tag.ts': async () => {
      throw new Error('inferred module must be overridden');
    },
    '/@lithono/elements/external-tag': Object.assign(
      async () => {
        loads++;
      },
      { tag: 'external-tag', clientOnly: true }
    ),
  });
  await registerServerElements(registry);
  assert.equal(loads, 0);
  assert.equal(registry.get('external-tag')?.id, '/@lithono/elements/external-tag');
  assert.equal(tagFromModuleId('/src/components/vanilla-tag.client.mjs'), 'vanilla-tag');
  assert.equal(isClientOnlyModule('/src/components/vanilla-tag.client.js'), true);
});

test('server registration failure identifies the claimed tag/import, preserves cause, and rejects startup', async () => {
  const cause = new Error('window is not defined');
  const registry = buildElementRegistry({
    '/@lithono/elements/broken-tag': Object.assign(
      async () => {
        throw cause;
      },
      { tag: 'broken-tag', clientOnly: false }
    ),
  });
  await assert.rejects(registerServerElements(registry), (error: Error) => {
    assert.match(error.message, /<broken-tag>.*\/@lithono\/elements\/broken-tag/);
    assert.match(error.message, /client-only/);
    assert.equal(error.cause, cause);
    return true;
  });
});

test('successful import without configured registration is an explicit server error', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'customElements');
  Object.defineProperty(globalThis, 'customElements', {
    configurable: true,
    value: { get: () => undefined },
  });
  try {
    const registry = buildElementRegistry({
      '/@lithono/elements/missing-tag': Object.assign(async () => ({}), {
        tag: 'missing-tag',
        clientOnly: false,
      }),
    });
    await assert.rejects(
      registerServerElements(registry),
      /did not register configured element <missing-tag>/
    );
  } finally {
    if (original) Object.defineProperty(globalThis, 'customElements', original);
    else Reflect.deleteProperty(globalThis, 'customElements');
  }
});

test('production client graph bundles actual Web Awesome, external SSR element and discovered JS/MJS', async () => {
  const root = fileURLToPath(new URL('./phase4-interop/', import.meta.url));
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      lithono({
        elements: {
          'wa-button': {
            import: '@awesome.me/webawesome/dist/components/button/button.js',
            mode: 'client-only',
          },
          'external-shadow': { import: './external/shadow.mjs', mode: 'ssr' },
        },
      }),
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: fileURLToPath(new URL('../src/framework/client/bootstrap.ts', import.meta.url)),
      },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) => item.output);
  const modules = outputs.flatMap((item) =>
    item.type === 'chunk' ? Object.keys(item.modules) : []
  );
  for (const suffix of [
    '/button/button.js',
    '/external/shadow.mjs',
    '/js-element.client.js',
    '/mjs-element.client.mjs',
  ]) {
    assert.ok(
      modules.some((id) => id.endsWith(suffix)),
      suffix
    );
  }
  const code = outputs
    .filter((item) => item.type === 'chunk')
    .map((item) => item.code)
    .join('\n');
  assert.ok(code.includes('/@lithono/elements/wa-button'));
  assert.ok(!modules.some((id) => id.includes('__vite-browser-external')));
});

test('uiSdkElements and resolveUiSdkTagEntry map @ui-sdk/web part tags to client-only entry points', () => {
  assert.equal(resolveUiSdkTagEntry('ui-tabs'), 'tabs');
  assert.equal(resolveUiSdkTagEntry('ui-tabs-tab'), 'tabs');
  assert.equal(resolveUiSdkTagEntry('ui-tabs-panel'), 'tabs');
  assert.equal(resolveUiSdkTagEntry('ui-dialog-trigger'), 'dialog');
  assert.equal(resolveUiSdkTagEntry('ui-overlay-host'), 'overlays');
  assert.equal(resolveUiSdkTagEntry('not-ui-sdk'), undefined);

  const catalog = uiSdkElements();
  assert.deepEqual(catalog['ui-tabs'], { import: '@ui-sdk/web/tabs', mode: 'client-only' });
  assert.deepEqual(catalog['ui-tabs-tab'], { import: '@ui-sdk/web/tabs', mode: 'client-only' });
  assert.deepEqual(catalog['ui-dialog-content'], {
    import: '@ui-sdk/web/dialog',
    mode: 'client-only',
  });
  assert.deepEqual(catalog['ui-combobox-input'], {
    import: '@ui-sdk/web/combobox',
    mode: 'client-only',
  });

  const filtered = uiSdkElements({ entries: ['tabs'] });
  assert.ok(filtered['ui-tabs']);
  assert.equal(filtered['ui-dialog'], undefined);
});

test('defineChoicePrimitive, defineDisclosurePrimitive, defineTogglePrimitive, defineTabsPrimitive, and UiPrimitiveController expose SSR-safe state and compiler detects data-url-param/data-action hydration', () => {
  const choice = defineChoicePrimitive({
    name: 'rating',
    slot: 'star',
    valueType: 'number',
    defaultValue: 2,
    itemAttrs: (state, val) => ({
      'data-filled': Number(val) <= state.value ? '' : undefined,
    }),
  });
  const choiceInst = choice({ id: 'choice-1', defaultValue: 3 });
  assert.deepEqual(choiceInst.get(), { value: 3, focused: null });
  (choiceInst.api as { setValue: (v: number) => void }).setValue(5);
  assert.equal((choiceInst.get() as { value: number }).value, 5);
  choiceInst.destroy();

  const disclosure = defineDisclosurePrimitive({ name: 'panel', defaultOpen: false });
  const discInst = disclosure({ id: 'disc-1' });
  assert.equal((discInst.get() as { open: boolean }).open, false);
  (discInst.api as { toggle: () => void }).toggle();
  assert.equal((discInst.get() as { open: boolean }).open, true);
  discInst.destroy();

  const toggle = defineTogglePrimitive({ name: 'mute', role: 'switch', defaultPressed: false });
  const toggleInst = toggle({ id: 'toggle-1' });
  assert.equal((toggleInst.get() as { pressed: boolean }).pressed, false);
  (toggleInst.api as { toggle: () => void }).toggle();
  assert.equal((toggleInst.get() as { pressed: boolean }).pressed, true);
  toggleInst.destroy();

  const tabs = defineTabsPrimitive({ name: 'settings', defaultValue: 'profile' });
  const tabsInst = tabs({ id: 'tabs-1' });
  assert.equal((tabsInst.get() as { value: string }).value, 'profile');
  (tabsInst.api as { select: (v: string) => void }).select('billing');
  assert.equal((tabsInst.get() as { value: string }).value, 'billing');
  tabsInst.destroy();

  const fakeHost = {
    id: 'fake-rating',
    addController: () => {},
    requestUpdate: () => {},
  };
  const ctrl = new UiPrimitiveController(fakeHost as never, choice, {
    itemSelector: 'button[data-value]',
    getOptions: () => ({ defaultValue: 4 }),
  });
  assert.equal(ctrl.state.value, 4);

  const compiledUrl = compileHtml('<ui-tabs data-url-param="tab"></ui-tabs>', {
    file: '/app/src/pages/tabs/page.html',
    kind: 'page',
  });
  assert.equal(compiledUrl.hydrate, true);

  const compiledAction = compileHtml('<ui-rating-stars data-action="rate"></ui-rating-stars>', {
    file: '/app/src/pages/rate/page.html',
    kind: 'page',
  });
  assert.equal(compiledAction.hydrate, true);
});

test('redefineCustomElement replaces SSR constructor so new fields and private methods work across HMR', async () => {
  await import('../src/framework/server/dom-shim.ts');
  const { html } = await import('lit');
  const { renderLight } = await import('../src/framework/client/render-light.ts');
  const { LithonoElement, redefineCustomElement } =
    await import('../src/framework/client/index.ts');
  const { renderPageTemplate } = await import('../src/framework/server/render.ts');

  const tag = 'test-hmr-redefine-el';

  class FirstEl extends LithonoElement {
    static root = 'light' as const;
    render() {
      return html`
        <span>v1</span>
      `;
    }
  }
  redefineCustomElement(tag, FirstEl);
  assert.equal(customElements.get(tag), FirstEl);

  class SecondEl extends LithonoElement {
    static root = 'light' as const;
    private pendingKeys = new Set<string>();

    override willUpdate(): void {
      this.pendingKeys.clear();
    }

    #label(): string {
      return `v2:${this.pendingKeys.size}`;
    }

    render() {
      return html`
        <span>${this.#label()}</span>
      `;
    }
  }
  redefineCustomElement(tag, SecondEl);
  assert.equal(customElements.get(tag), SecondEl);
  assert.equal(customElements.getName(SecondEl), tag);
  assert.equal(customElements.getName(FirstEl), null);

  const rendered = await renderPageTemplate(html`
    <test-hmr-redefine-el>${renderLight()}</test-hmr-redefine-el>
  `);
  assert.match(rendered.chunks.join(''), /v2:0/);
});
