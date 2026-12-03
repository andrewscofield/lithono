import { html as litHtml, noChange as litNoChange, nothing as litNothing } from 'lit';
import { repeat as litRepeat } from 'lit/directives/repeat.js';
import { when as litWhen } from 'lit/directives/when.js';
import { choose as litChoose } from 'lit/directives/choose.js';
import { join as litJoin } from 'lit/directives/join.js';
import { keyed as litKeyed } from 'lit/directives/keyed.js';
import { classMap as litClassMap } from 'lit/directives/class-map.js';
import { styleMap as litStyleMap } from 'lit/directives/style-map.js';
import { ifDefined as litIfDefined } from 'lit/directives/if-defined.js';
import { live as litLive } from 'lit/directives/live.js';

/** Stable names for client chunks (lit's published ESM uses single-letter locals). */
export const html = litHtml;
export const nothing = litNothing;
export const noChange = litNoChange;
export const repeat = litRepeat;
export const when = litWhen;
export const choose = litChoose;
export const join = litJoin;
export const keyed = litKeyed;
export const classMap = litClassMap;
export const styleMap = litStyleMap;
export const ifDefined = litIfDefined;
export const live = litLive;
