import { property } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';
import type {
  ConnectionId,
  VisualFileSpec,
  VisualLayer,
  VisualZoom,
} from '@/lib/visual-guide-model.ts';

export default class LithonoVisualFiles extends LithonoElement {
  static root = 'light' as const;

  @property({ attribute: false }) files: readonly VisualFileSpec[] = [];
  @property({ type: String }) zoom: VisualZoom = 'blueprint';
  @property({ type: String }) layers = 'html,css,ts';
  @property({ type: String }) activeConnection: ConnectionId | null = null;

  isLayerOn(layer: VisualLayer): boolean {
    return this.layers.split(',').includes(layer);
  }

  isFileHighlighted(file: VisualFileSpec): boolean {
    if (!this.activeConnection) return false;
    return file.lines.some((line) => line.connection === this.activeConnection);
  }

  layerTitle(layer: VisualLayer): string {
    if (layer === 'html') return 'HTML';
    if (layer === 'css') return 'CSS';
    return 'TS';
  }
}
