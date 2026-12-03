import { property, state } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';
import {
  VISUAL_BUILT_BUCKETS,
  VISUAL_CONNECTIONS,
  VISUAL_FILES,
  VISUAL_REGIONS,
  ZOOM_ORDER,
  buildVisualGuideHref,
  parseControls,
  parseExpandHref,
  parseFocus,
  parseLayers,
  parseView,
  parseZoom,
  type ConnectionId,
  type VisualBuiltBucket,
  type VisualControls,
  type VisualFileSpec,
  type VisualFocus,
  type VisualLayer,
  type VisualRegionSpec,
  type VisualView,
  type VisualZoom,
} from '@/lib/visual-guide-model.ts';

export default class LithonoVisualGuide extends LithonoElement {
  static root = 'light' as const;

  @property({ type: String, reflect: true }) zoom: VisualZoom = 'blueprint';
  @property({ type: String, attribute: 'focus', reflect: true }) focusRegion: VisualFocus = 'all';
  @property({ type: String, reflect: true }) view: VisualView = 'source';
  @property({ type: String, reflect: true }) layers = 'html,css,ts';
  @property({ type: Boolean, reflect: true }) compact = false;
  @property({ type: String, reflect: true }) controls: VisualControls = 'full';
  @property({ type: String, attribute: 'expand-href' }) expandHref = '';

  @state() activeConnection: ConnectionId | null = null;
  @state() previewQuantity = 1;

  override connectedCallback() {
    if (typeof document !== 'undefined') {
      this.querySelector('.lvg-noscript')?.remove();
    }
    super.connectedCallback();
  }

  readonly regions = VISUAL_REGIONS;
  readonly connections = VISUAL_CONNECTIONS;
  readonly builtBuckets = VISUAL_BUILT_BUCKETS;
  readonly layerList: readonly VisualLayer[] = ['html', 'css', 'ts'];
  readonly focusOrder: readonly VisualFocus[] = ['all', 'layout', 'page', 'fragment', 'component'];
  readonly childRegions: readonly Exclude<VisualFocus, 'all' | 'layout' | 'page'>[] = ['fragment', 'component'];

  get safeZoom(): VisualZoom {
    return parseZoom(this.zoom, 'blueprint');
  }

  get zoomIndex(): number {
    return ZOOM_ORDER.indexOf(this.safeZoom);
  }

  get safeFocus(): VisualFocus {
    return parseFocus(this.focusRegion, 'all');
  }

  get safeView(): VisualView {
    return parseView(this.view, 'source');
  }

  get safeControls(): VisualControls {
    return parseControls(this.controls, this.compact ? 'minimal' : 'full');
  }

  get activeLayers(): Set<VisualLayer> {
    return new Set(parseLayers(this.layers, ['html', 'css', 'ts']));
  }

  get hasHtml(): boolean {
    return this.activeLayers.has('html');
  }

  get hasCss(): boolean {
    return this.activeLayers.has('css');
  }

  get hasTs(): boolean {
    return this.activeLayers.has('ts');
  }

  get focusedRegion(): VisualRegionSpec | null {
    const f = this.safeFocus;
    return f === 'all' ? null : VISUAL_REGIONS[f];
  }

  get resolvedExpandHref(): string {
    if (this.expandHref) return parseExpandHref(this.expandHref);
    return buildVisualGuideHref({
      focus: this.safeFocus,
      zoom: this.safeZoom,
      view: this.safeView,
      layers: [...this.activeLayers],
    });
  }

  get activeConnectionSpec() {
    return this.activeConnection
      ? VISUAL_CONNECTIONS.find((item) => item.id === this.activeConnection) ?? null
      : null;
  }

  get zoomLabel(): string {
    if (this.safeZoom === 'blocks') return '1 · Colored Blocks';
    if (this.safeZoom === 'blueprint') return '2 · Labeled Blueprint';
    return '3 · Real Code';
  }

  filesFor(region: Exclude<VisualFocus, 'all'>): VisualFileSpec[] {
    return VISUAL_FILES.filter((file) => file.region === region);
  }

  filesForBucket(bucket: VisualBuiltBucket): VisualFileSpec[] {
    return bucket.fileIds
      .map((id) => VISUAL_FILES.find((file) => file.id === id))
      .filter((file): file is VisualFileSpec => Boolean(file));
  }

  isRegionDimmed(region: Exclude<VisualFocus, 'all'>): boolean {
    const f = this.safeFocus;
    return f !== 'all' && f !== region;
  }

  isRegionFocused(region: Exclude<VisualFocus, 'all'>): boolean {
    return this.safeFocus === region;
  }

  isLayerOn(layer: VisualLayer): boolean {
    return this.activeLayers.has(layer);
  }

  isFileHighlighted(file: VisualFileSpec): boolean {
    if (!this.activeConnection) return false;
    return file.lines.some((line) => line.connection === this.activeConnection);
  }

  focusTitle(target: VisualFocus): string {
    return target === 'all' ? 'All' : VISUAL_REGIONS[target].shortTitle;
  }

  layerTitle(layer: VisualLayer): string {
    if (layer === 'html') return 'HTML';
    if (layer === 'css') return 'CSS';
    return 'TS';
  }

  setZoom = (next: VisualZoom) => {
    this.zoom = next;
  };

  stepZoom = (delta: number) => {
    const nextIdx = Math.max(0, Math.min(ZOOM_ORDER.length - 1, this.zoomIndex + delta));
    this.zoom = ZOOM_ORDER[nextIdx]!;
  };

  onZoomInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const idx = Number(input.value);
    if (idx >= 0 && idx < ZOOM_ORDER.length) {
      this.zoom = ZOOM_ORDER[idx]!;
    }
  };

  setFocus = (next: VisualFocus) => {
    this.focusRegion = this.safeFocus === next && next !== 'all' ? 'all' : next;
  };

  setView = (next: VisualView) => {
    this.view = next;
  };

  toggleLayer = (layer: VisualLayer) => {
    const current = new Set(this.activeLayers);
    if (current.has(layer)) {
      if (current.size === 1) return;
      current.delete(layer);
    } else {
      current.add(layer);
    }
    this.layers = this.layerList.filter((item) => current.has(item)).join(',');
  };

  toggleConnection = (id: ConnectionId) => {
    this.activeConnection = this.activeConnection === id ? null : id;
  };

  selectRegionClick = (event: Event, region: Exclude<VisualFocus, 'all'>) => {
    event.stopPropagation();
    this.setFocus(region);
  };

  incrementPreview = () => {
    if (!this.hasTs) return;
    if (this.previewQuantity < 8) this.previewQuantity += 1;
  };

  decrementPreview = () => {
    if (!this.hasTs) return;
    if (this.previewQuantity > 1) this.previewQuantity -= 1;
  };
}
