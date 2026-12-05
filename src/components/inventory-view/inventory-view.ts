import { createUrlState, revalidateUrlState, subscribeValues } from 'lithono/client';
import { inventoryQuery } from '../../lib/inventory-query.ts';
import type { InventoryEditor } from '../inventory-editor/inventory-editor.ts';
import type { Item } from '../../server/repositories/inventory.ts';

if (typeof HTMLElement !== 'undefined') {
  class InventoryView extends HTMLElement {
    private createState() {
      return createUrlState(inventoryQuery, { revalidate: revalidateUrlState });
    }
    private url?: ReturnType<InventoryView['createState']>;
    private submit = (event: Event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.method !== 'get') return;
      event.preventDefault();
      const input = inventoryQuery.read(new URLSearchParams(new FormData(form) as never));
      void this.url
        ?.patch({ ...input, page: 1 }, { history: 'push', effect: 'revalidate' })
        .catch(() => {
          this.querySelector('[data-url-error]')!.textContent =
            'Inventory refresh failed; use native links or retry.';
        });
    };
    private unsubscribe?: () => void;
    connectedCallback() {
      if (typeof window === 'undefined') return;
      this.unsubscribe = subscribeValues<Item>(this, async (item) => {
        await customElements.whenDefined('inventory-editor');
        const editor = this.querySelector<InventoryEditor>(
          `inventory-editor[data-item-id="${CSS.escape(item.id)}"]`
        );
        if (!editor) return;
        await editor.updateComplete;
        if (editor.isConnected && editor.item && editor.item.version < item.version) editor.item = item;
      });
      this.url = this.createState();
      this.url.start();
      this.addEventListener('submit', this.submit);
    }
    disconnectedCallback() {
      this.unsubscribe?.();
      this.url?.dispose();
      this.removeEventListener('submit', this.submit);
    }
  }
  if (typeof customElements !== 'undefined' && !customElements.get('inventory-view'))
    customElements.define('inventory-view', InventoryView);
}
