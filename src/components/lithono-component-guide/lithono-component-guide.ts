import { property } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';
import {
  COMPONENT_SHAPES,
  COMPONENT_SHAPE_ORDER,
  parseComponentShape,
  type ComponentShape,
  type ComponentShapeSpec,
} from '@/lib/component-guide-model.ts';

export default class LithonoComponentGuide extends LithonoElement {
  static root = 'light' as const;

  @property({ type: String, reflect: true }) shape: ComponentShape = 'trio';
  @property({ type: Boolean, reflect: true }) compact = false;

  readonly shapeOrder = COMPONENT_SHAPE_ORDER;
  readonly shapes = COMPONENT_SHAPES;

  override connectedCallback() {
    if (typeof document !== 'undefined') {
      this.querySelector('.lcg-noscript')?.remove();
    }
    super.connectedCallback();
  }

  get safeShape(): ComponentShape {
    return parseComponentShape(this.shape, 'trio');
  }

  get current(): ComponentShapeSpec {
    return COMPONENT_SHAPES[this.safeShape];
  }

  selectShape(next: ComponentShape): void {
    this.shape = next;
  }

  layerLabel(layer: 'html' | 'css' | 'ts'): string {
    return layer.toUpperCase();
  }
}
