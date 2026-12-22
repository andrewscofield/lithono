import { customElement, property, state } from 'lit/decorators.js';
import { LithonoElement, createUrlState, revalidateUrlState } from 'lithono/client';
import { propertyQuery, propertyHref } from '../../lib/property-query.ts';
import type { PropertyQuery } from '../../lib/property-query.ts';
import '../property-map/property-map.ts';
import './property-filters.css';

export interface ExplorerData {
  query: PropertyQuery;
  map: { styleUrl?: string; attribution?: string };
  href: string;
  pages: number;
}

@customElement('property-filters')
export class PropertyFilters extends LithonoElement {
  static root = 'light' as const;
  static hydrate = true;
  @property({ attribute: false }) data?: ExplorerData;
  @state() private view: 'list' | 'map' | undefined;
  @state() private error = '';
  private url?: ReturnType<typeof this.createState>;
  private createState() { return createUrlState(propertyQuery); }
  private unsubscribe?: () => void;
  private connectedBefore = false;
  private onSubmit = (event: Event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    const input = new URLSearchParams(new FormData(form) as never);
    const values = propertyQuery.read(input);
    void this.url?.patch({ ...values, page: 1, view: this.view ?? 'list' }, { history: 'push', effect: 'revalidate' })
      .catch(() => { this.error = 'Results could not refresh. Use the native search link or retry.'; });
  };
  private onClick = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-view]');
    if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void this.url?.patch({ view: link.dataset.view as 'list' | 'map' }, { history: 'push', effect: 'local' });
  };
  override connectedCallback() {
    super.connectedCallback();
    if (typeof window === 'undefined') return;
    this.url = createUrlState(propertyQuery, {
      mcp: {
        name: 'filter_properties',
        description: 'Filter, sort, paginate, or switch the property listings view',
      },
      revalidate: context => {
        // View-only history entries are local: result snapshots need no reload.
        const loaded = this.data?.query;
        const same = loaded && Object.keys(loaded).every(key => key === 'view' || loaded[key as keyof PropertyQuery] === context.values[key as keyof PropertyQuery]);
        return same ? Promise.resolve(() => {}) : revalidateUrlState(context);
      },
      onError: () => { this.error = 'Results could not refresh. Retry search or follow a native result link.'; },
    });
    this.unsubscribe = this.url.subscribe(({ values }) => { this.view = values.view; this.requestUpdate(); });
    this.url.start();
    if (this.connectedBefore) void this.url.refresh().catch(() => { this.error = 'Results could not refresh after reconnect. Retry search.'; });
    this.connectedBefore = true;
    this.addEventListener('submit', this.onSubmit);
    this.addEventListener('click', this.onClick);
  }
  override disconnectedCallback() {
    this.removeEventListener('submit', this.onSubmit);
    this.removeEventListener('click', this.onClick);
    this.unsubscribe?.();
    this.url?.dispose();
    this.url = undefined;
    super.disconnectedCallback();
  }
  override shouldRender(): boolean {
    return Boolean(this.data);
  }
  protected get currentHref(): string {
    return this.url?.current.href ?? this.data!.href;
  }
  protected get currentQuery(): PropertyQuery {
    return this.url?.current.values ?? this.data!.query;
  }
  protected get currentView(): 'list' | 'map' {
    return this.view ?? this.currentQuery.view;
  }
  protected get unrelatedParams(): [string, string][] {
    const q = this.currentQuery;
    return [...new URL(this.currentHref).searchParams].filter(([key]) => !(key in q));
  }
  protected viewHref(view: 'list' | 'map'): string {
    return propertyHref(this.currentHref, { view });
  }
  protected pageHref(page: number): string {
    return propertyHref(this.currentHref, { page });
  }
}
export default PropertyFilters;
