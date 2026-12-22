import { property, state, customElement } from 'lit/decorators.js';
import { LithonoElement, createUrlState, revalidateUrlState, webmcpTool } from 'lithono/client';
import { dashboardQuery } from '../../lib/dashboard-query.ts';
import type { DashboardData } from '../../pages/dashboard/page.ts';
import '../dashboard-status/dashboard-status.ts';
import '../dashboard-chart/dashboard-chart.ts';
import './dashboard-view.css';

@customElement('dashboard-view')
export class DashboardView extends LithonoElement {
  static root = 'light' as const;
  static hydrate = true;
  @property({ attribute: false }) data?: DashboardData;
  @state() private error = '';
  @state() private menu = false;
  @state() private delay: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  private url?: ReturnType<typeof this.createState>;
  private createState() { return createUrlState(dashboardQuery, { revalidate: revalidateUrlState,
    mcp: { name: 'filter_dashboard', description: 'Filter analytics dashboard metrics by project and day range' },
    onError: () => { this.error = 'Dashboard refresh failed. Retry or use a native project link.'; } }); }
  private unsubscribe?: () => void;
  private generation = 0;
  private connectedBefore = false;
  private submit = (event: Event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.method !== 'get') return;
    event.preventDefault();
    void this.url?.patch(dashboardQuery.read(new URLSearchParams(new FormData(form) as never)),
      { history: 'push', effect: 'revalidate' }).catch(() => { this.error = 'Dashboard refresh failed. Retry or use a native project link.'; });
  };
  override connectedCallback() {
    super.connectedCallback();
    if (typeof window === 'undefined') return;
    this.url = this.createState();
    this.unsubscribe = this.url.subscribe(() => this.requestUpdate());
    this.url.start();
    if (this.connectedBefore) void this.url.refresh().catch(() => { this.error = 'Refresh after reconnect failed. Use a native project link.'; });
    this.connectedBefore = true;
    this.addEventListener('submit', this.submit);
  }
  override disconnectedCallback() {
    this.generation++;
    if (this.delay === 'loading') this.delay = 'idle';
    this.removeEventListener('submit', this.submit);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.url?.dispose();
    this.url = undefined;
    super.disconnectedCallback();
  }
  @webmcpTool({
    name: 'get_dashboard_summary',
    description: 'Inspect current dashboard query filters, menu state, and optional counter widget status',
    annotations: { readOnlyHint: true, idempotentHint: true },
  })
  getSummary() {
    return {
      query: this.url?.current.values ?? this.data?.query ?? null,
      menuOpen: this.menu,
      counterState: this.delay,
      error: this.error || null,
    };
  }
  protected async loadCounter() {
    this.delay = 'loading';
    const generation = this.generation;
    try {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (!this.isConnected || generation !== this.generation) return;
      await import('../dashboard-counter/dashboard-counter.ts');
      if (this.isConnected && generation === this.generation) {
        this.delay = 'ready';
        const slot = this.querySelector<HTMLElement>('[data-delayed-widget]');
        if (slot && !slot.querySelector('dashboard-counter')) {
          slot.replaceChildren(document.createElement('dashboard-counter'));
        }
      }
    } catch { if (generation === this.generation) this.delay = 'error'; }
  }
  protected toggleMenu() {
    this.menu = !this.menu;
    const slot = this.querySelector<HTMLElement>('[data-chart-controls]');
    if (!slot) return;
    if (this.menu) {
      const sw = document.createElement('wa-switch');
      sw.setAttribute('checked', '');
      sw.textContent = 'Show enhanced chart';
      sw.addEventListener('change', (event) => {
        const chart = this.querySelector<HTMLElement>('dashboard-chart');
        if (chart) chart.hidden = !(event.target as HTMLElement & { checked: boolean }).checked;
      });
      slot.replaceChildren(sw);
    } else {
      slot.replaceChildren();
    }
  }
  protected get unrelatedParams(): [string, string][] {
    const href = this.url?.current.href ?? this.data?.href;
    return href
      ? [...new URL(href).searchParams].filter(([key]) => !['project', 'range', '_action'].includes(key))
      : [];
  }
}
export default DashboardView;
