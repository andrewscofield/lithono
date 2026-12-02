import { html } from 'lit';
import { property } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';
import { UiPrimitiveController, defineChoicePrimitive } from 'lithono/ui';

export const ratingPrimitive = defineChoicePrimitive({
  name: 'rating',
  slot: 'star',
  valueType: 'number',
  defaultValue: 0,
  orientation: 'horizontal',
  loop: true,
  itemAttrs: (state, starVal) => ({
    'data-filled': Number(starVal) <= state.value ? '' : undefined,
  }),
});

export default class UiRatingStars extends LithonoElement {
  @property({ type: Number, reflect: true })
  value = 0;

  ratingCtrl = new UiPrimitiveController(this, ratingPrimitive, {
    itemSelector: 'button[data-value]',
    getOptions: () => ({
      value: this.value,
      defaultValue: this.value,
      onValueChange: (newValue: number, details: { reason?: string }) => {
        this.value = newValue;
        this.dispatchEvent(
          new CustomEvent('valuechange', {
            detail: { value: newValue, reason: details?.reason },
            bubbles: true,
            composed: true,
          })
        );
      },
    }),
  });

  override render() {
    return html``;
  }
}
