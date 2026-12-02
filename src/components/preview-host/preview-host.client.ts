const previews = {
  'light-counter': async () => { await import('../directory-counter/directory-counter.ts'); return document.createElement('directory-counter'); },
  'vanilla-counter': async () => { await import('../../previews/vanilla.ts'); return document.createElement('directory-vanilla'); },
  'shadow-counter': async () => { await import('../../previews/shadow.ts'); return document.createElement('directory-shadow'); },
  'wa-button': async () => { await import('@awesome.me/webawesome/dist/styles/webawesome.css'); await import('@awesome.me/webawesome/dist/components/button/button.js'); const element = document.createElement('wa-button'); element.textContent = 'Web Awesome clicks: 0'; let count = 0; element.addEventListener('click', () => { element.textContent = `Web Awesome clicks: ${++count}`; }); return element; },
  'wa-switch': async () => {
    await import('@awesome.me/webawesome/dist/styles/webawesome.css');
    await import('@awesome.me/webawesome/dist/components/switch/switch.js');
    const container = document.createElement('div');
    container.className = 'stack';
    const element = document.createElement('wa-switch');
    element.textContent = 'Enable notifications';
    const status = document.createElement('output');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Notifications are off';
    element.addEventListener('change', () => { status.textContent = element.checked ? 'Notifications are on' : 'Notifications are off'; });
    container.append(element, status);
    return container;
  },
  'ui-tabs': async () => {
    await import('@ui-sdk/web/tabs');
    const tabs = document.createElement('ui-tabs');
    tabs.setAttribute('default-value', 'overview');
    const list = document.createElement('ui-tabs-list');
    list.setAttribute('role', 'tablist');
    const overviewTab = document.createElement('ui-tabs-tab');
    overviewTab.setAttribute('value', 'overview');
    const overviewBtn = document.createElement('button');
    overviewBtn.type = 'button';
    overviewBtn.className = 'btn';
    overviewBtn.textContent = 'Overview';
    overviewTab.append(overviewBtn);
    const specsTab = document.createElement('ui-tabs-tab');
    specsTab.setAttribute('value', 'specs');
    const specsBtn = document.createElement('button');
    specsBtn.type = 'button';
    specsBtn.className = 'btn';
    specsBtn.textContent = 'Specs';
    specsTab.append(specsBtn);
    list.append(overviewTab, specsTab);
    const overviewPanel = document.createElement('ui-tabs-panel');
    overviewPanel.setAttribute('value', 'overview');
    overviewPanel.textContent = 'Overview panel content.';
    const specsPanel = document.createElement('ui-tabs-panel');
    specsPanel.setAttribute('value', 'specs');
    specsPanel.textContent = 'Specs panel content.';
    tabs.append(list, overviewPanel, specsPanel);
    return tabs;
  },
  'ui-dialog': async () => {
    await import('@ui-sdk/web/dialog');
    const dialog = document.createElement('ui-dialog');
    const trigger = document.createElement('ui-dialog-trigger');
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn';
    openBtn.textContent = 'Open UI SDK dialog';
    trigger.append(openBtn);
    const content = document.createElement('ui-dialog-content');
    const title = document.createElement('ui-dialog-title');
    const heading = document.createElement('h3');
    heading.textContent = 'Accessible dialog';
    title.append(heading);
    const description = document.createElement('ui-dialog-description');
    const copy = document.createElement('p');
    copy.textContent = 'Headless light-DOM behavior from @ui-sdk/web.';
    description.append(copy);
    const close = document.createElement('ui-dialog-close');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = 'Close UI SDK dialog';
    close.append(closeBtn);
    content.append(title, description, close);
    dialog.append(trigger, content);
    return dialog;
  },
  'ui-primitive-rating': async () => {
    await import('../ui-rating-stars/ui-rating-stars.ts');
    const container = document.createElement('div');
    container.className = 'stack';
    const rating = document.createElement('ui-rating-stars');
    rating.setAttribute('value', '3');
    rating.className = 'row';
    for (let i = 1; i <= 5; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.dataset.value = String(i);
      btn.setAttribute('aria-label', `${i} ${i === 1 ? 'star' : 'stars'}`);
      btn.textContent = '★';
      rating.append(btn);
    }
    const output = document.createElement('output');
    output.setAttribute('aria-live', 'polite');
    output.textContent = 'Rating: 3 / 5';
    rating.addEventListener('valuechange', (event) => {
      const val = (event as CustomEvent<{ value: number }>).detail?.value;
      output.textContent = `Rating: ${val} / 5`;
    });
    container.append(rating, output);
    return container;
  },
  ...Object.fromEntries(['native-details', 'native-form', 'native-progress', 'native-meter', 'native-dialog', 'native-output', 'native-validation'].map(name => [name, async () => (await import('../../previews/native.ts')).createNative(name)])),
} satisfies Record<string, () => Promise<HTMLElement>>;

class PreviewHost extends HTMLElement {
  private generation = 0;
  connectedCallback() {
    this.addEventListener('click', this.activate);
    const button = this.querySelector<HTMLButtonElement>('[data-activate]')!;
    button.disabled = false;
    if (!this.hasAttribute('manual') && !this.querySelector('[data-preview]')!.childElementCount) void this.load(button);
  }
  disconnectedCallback() { ++this.generation; this.removeEventListener('click', this.activate); }
  private activate = async (event: Event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-activate]');
    if (!button || !this.contains(button)) return;
    await this.load(button);
  };
  private load = async (button: HTMLButtonElement) => {
    const output = this.querySelector<HTMLElement>('[data-preview]')!;
    const status = this.querySelector<HTMLElement>('[role="status"]')!;
    const name = this.dataset.example ?? '';
    const load = Object.hasOwn(previews, name) ? previews[name as keyof typeof previews] : undefined;
    const generation = ++this.generation;
    button.disabled = true;
    status.textContent = 'Loading selected preview…';
    try {
      if (!load) throw new Error('Unknown preview');
      const element = await load();
      if (!this.isConnected || generation !== this.generation) return;
      output.replaceChildren(element);
      // Lit render failures reject updateComplete and stay local to this host.
      if ('updateComplete' in element) await element.updateComplete;
      status.textContent = 'Preview ready. Browser-only example; no server rendering implied.';
      button.hidden = true;
    } catch (error) {
      if (!this.isConnected || generation !== this.generation) return;
      output.replaceChildren();
      status.textContent = 'Preview failed to load. Retry or use the source and catalogue links below.';
      console.error('Directory preview failed:', name, error);
      button.disabled = false;
      button.hidden = false;
      button.textContent = 'Retry preview';
    }
  };
}
customElements.define('preview-host', PreviewHost);
