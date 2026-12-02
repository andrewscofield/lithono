import type { ReactiveController, ReactiveControllerHost } from 'lit';
import {
  createChange,
  createRovingFocus,
  definePrimitive,
  type Attrs,
  type Part,
  type Primitive,
  type PrimitiveInstance,
  type RovingOrientation,
} from '@ui-sdk/core';
import {
  applyAttrs,
  attrs as partAttrs,
  bind as bindPart,
  conditional,
  connect as connectPart,
  present as isPresent,
  releaseAttrs,
  subscribe as subscribePart,
} from '@ui-sdk/core/renderer';

type HostElement = ReactiveControllerHost & HTMLElement;

export type PrimitiveLike<
  TOptions extends Record<string, unknown> = Record<string, unknown>,
> =
  | Primitive
  | ((options: TOptions & { id: string }) => PrimitiveInstance)
  | {
      create(options: TOptions & { id: string }): PrimitiveInstance;
      slots?: Record<string, unknown>;
      options?: Record<string, unknown>;
    };

export type OptionsOfPrimitive<TPrimitive> = TPrimitive extends {
  create(options: infer O): PrimitiveInstance;
}
  ? Omit<O, 'id'>
  : TPrimitive extends (options: infer O) => PrimitiveInstance
    ? Omit<O, 'id'>
    : Record<string, unknown>;

export interface UiSlotBindingConfig {
  /** CSS selector relative to the host element to match light-DOM children for this slot. */
  selector: string;
  /** Optional custom props extractor for matched elements. Defaults to `{ value: el.dataset.value, id: el.id || undefined }`. */
  props?: (el: HTMLElement) => Record<string, unknown>;
}

export interface UiPrimitiveControllerOptions<
  TOptions extends Record<string, unknown> = Record<string, unknown>,
> {
  /** Selector for matching repeated light-DOM item children (e.g. `'button[data-value]'`). */
  itemSelector?: string;
  /** Explicit slot name to mount `itemSelector` matches onto (inferred automatically if omitted). */
  itemSlot?: string;
  /** Map of slot names to CSS selectors or binding configs (also auto-binds `[data-slot="..."]` children). */
  slots?: Record<string, string | UiSlotBindingConfig>;
  /** Whether to mount the `'root'` slot on the host element itself when defined (default: `true`). */
  mountRoot?: boolean;
  /** Custom slot prop builder for `itemSelector` elements. */
  getItemProps?: (el: HTMLElement) => Record<string, unknown>;
  /** Returns options passed to the primitive on connect and host updates. */
  getOptions?: () => TOptions;
  /** Explicit instance id prefix. */
  id?: string;
  /** Automatically dispatch DOM `CustomEvent`s (e.g. `valuechange`) when `on*Change` callbacks run without an explicit handler (default: `true`). */
  dispatchEvents?: boolean;
}

interface MountedSlotRecord {
  slot: string;
  el: HTMLElement;
  record: Part;
  sync: () => void;
  cleanup: () => void;
}

interface SlotDefLike {
  focus?: unknown;
  bind?: unknown;
}

let controllerCounter = 0;

function extractElementProps(el: HTMLElement): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  if (el.id) props.id = el.id;
  const dataVal = el.getAttribute('data-value') ?? el.dataset?.value;
  if (dataVal !== null && dataVal !== undefined) props.value = dataVal;
  if (el.hasAttribute('disabled')) props.disabled = true;
  if (el.getAttribute('name')) props.name = el.getAttribute('name');
  return props;
}

function inferItemSlotName(
  primitive: PrimitiveLike<Record<string, unknown>>,
  explicit?: string
): string | undefined {
  if (explicit) return explicit;
  const slots = (primitive as { slots?: Record<string, unknown> }).slots;
  if (!slots) return 'item';
  const keys = Object.keys(slots).filter((key) => key !== 'root');
  if (keys.length === 1) return keys[0];
  for (const preferred of ['item', 'star', 'tab', 'trigger', 'option', 'radio']) {
    if (keys.includes(preferred)) return preferred;
  }
  return keys[0];
}

function instantiatePrimitive<TOptions extends Record<string, unknown>>(
  primitive: PrimitiveLike<TOptions>,
  options: TOptions & { id: string }
): PrimitiveInstance {
  if (typeof primitive === 'function') {
    return primitive(options);
  }
  return primitive.create(options);
}

/**
 * Lit `ReactiveController` that connects any `@ui-sdk/core` primitive (`definePrimitive(...)`
 * or built-in `@ui-sdk/core/*` primitives) to a Lit/Lithono light-DOM host element and its
 * server-rendered or template-rendered DOM children.
 */
export class UiPrimitiveController<
  TPrimitive extends PrimitiveLike<Record<string, unknown>> = PrimitiveLike<Record<string, unknown>>,
> implements ReactiveController
{
  readonly host: HostElement;
  readonly primitive: TPrimitive;
  readonly options: UiPrimitiveControllerOptions<OptionsOfPrimitive<TPrimitive>>;
  readonly itemSelector?: string;
  readonly getOptions: () => OptionsOfPrimitive<TPrimitive>;

  instance: PrimitiveInstance | null = null;

  #id: string;
  #channel: string;
  #unsubscribe: (() => void) | null = null;
  #cleanups: Array<() => void> = [];
  #mounted = new Map<string, MountedSlotRecord>();
  #observer: MutationObserver | null = null;
  #connected = false;
  #hostEventCleanup: (() => void) | null = null;

  constructor(
    host: HostElement,
    primitive: TPrimitive,
    options: UiPrimitiveControllerOptions<OptionsOfPrimitive<TPrimitive>> = {}
  ) {
    this.host = host;
    this.primitive = primitive;
    this.options = options;
    this.itemSelector = options.itemSelector;
    this.getOptions = options.getOptions ?? (() => ({}) as OptionsOfPrimitive<TPrimitive>);
    this.#id = options.id || `lithono-ui-${++controllerCounter}`;
    this.#channel = `lithono-ui:${this.#id}`;
    host.addController(this);
  }

  get state(): Record<string, unknown> {
    if (this.instance) {
      return this.instance.get() as Record<string, unknown>;
    }
    const raw = this.#buildOptions();
    if (typeof (this.primitive as Primitive).options === 'object' || typeof this.primitive === 'function') {
      try {
        const preview = instantiatePrimitive(
          this.primitive as PrimitiveLike<Record<string, unknown>>,
          raw
        );
        const start = preview.get() as Record<string, unknown>;
        preview.destroy();
        return start;
      } catch {
        return {};
      }
    }
    return {};
  }

  get api(): Record<string, unknown> | undefined {
    return this.instance?.api as Record<string, unknown> | undefined;
  }

  #buildOptions(): Record<string, unknown> & { id: string } {
    const userOptions = (this.getOptions() ?? {}) as Record<string, unknown>;
    const resolvedId = (userOptions.id as string | undefined) || this.host.id || this.#id;
    const base: Record<string, unknown> & { id: string } = {
      ...userOptions,
      id: resolvedId,
    };

    if (this.options.dispatchEvents === false) {
      return base;
    }

    return new Proxy(base, {
      get: (target, prop, receiver) => {
        if (typeof prop === 'string' && !(prop in target) && /^on[A-Z]/.test(prop)) {
          return (value: unknown, details?: Record<string, unknown>) => {
            if (typeof document === 'undefined' || !this.#connected) return;
            const eventName = prop.slice(2).toLowerCase();
            const detail =
              details && typeof details === 'object'
                ? { ...details, value }
                : { value };
            this.host.dispatchEvent(
              new CustomEvent(eventName, {
                detail,
                bubbles: true,
                composed: true,
              })
            );
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  #getSlotDef(slot: string): SlotDefLike | undefined {
    const slots = (this.primitive as { slots?: Record<string, SlotDefLike> }).slots;
    return slots?.[slot];
  }

  #hasSlot(slot: string): boolean {
    const slots = (this.primitive as { slots?: Record<string, unknown> }).slots;
    if (!slots) return slot === 'root';
    return slot in slots;
  }

  hostConnected(): void {
    if (typeof document === 'undefined') return;
    if (this.#connected && this.instance) {
      this._syncSlotAttributes();
      return;
    }
    this.#connected = true;
    this.instance = instantiatePrimitive(
      this.primitive as PrimitiveLike<Record<string, unknown>>,
      this.#buildOptions()
    );
    this.#unsubscribe = this.instance.subscribe(() => {
      this._syncSlotAttributes();
      this.host.requestUpdate();
    });

    if (this.options.mountRoot !== false && this.#hasSlot('root')) {
      this.mountSlot('root', this.host, {});
    }

    this._bindExistingChildren();

    if (typeof MutationObserver !== 'undefined') {
      this.#observer = new MutationObserver(() => {
        this._bindExistingChildren();
      });
      this.#observer.observe(this.host, { childList: true, subtree: true });
    }
  }

  hostUpdated(): void {
    if (typeof document === 'undefined' || !this.instance) return;
    this.instance.setOptions(this.#buildOptions());
    this._bindExistingChildren();
    this._syncSlotAttributes();
  }

  hostDisconnected(): void {
    this.#connected = false;
    this.#observer?.disconnect();
    this.#observer = null;
    this.#hostEventCleanup?.();
    this.#hostEventCleanup = null;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    for (const entry of this.#mounted.values()) {
      entry.cleanup();
    }
    this.#mounted.clear();
    for (const cleanup of this.#cleanups) {
      cleanup();
    }
    this.#cleanups = [];
    this.instance?.destroy();
    this.instance = null;
  }

  mountSlot(
    slot: string,
    el: HTMLElement,
    props: Record<string, unknown> = {}
  ): () => void {
    if (!this.instance) return () => {};

    const resolvedProps: Record<string, unknown> = {
      ...extractElementProps(el),
      ...props,
    };
    const key = String(resolvedProps.id ?? resolvedProps.value ?? '');
    const mountKey = `${slot}:${key}:${this.#mounted.size}`;
    for (const existing of this.#mounted.values()) {
      if (existing.slot === slot && existing.el === el) {
        existing.sync();
        return existing.cleanup;
      }
    }

    const record = this.instance.part(slot, resolvedProps);
    const slotDef = this.#getSlotDef(slot);
    const usesRoving = slotDef?.focus === 'roving';
    const hasCustomBind = typeof slotDef?.bind === 'function';

    let unbind: (() => void) | undefined;
    let disconnect: (() => void) | undefined;
    let rovingUnbind: (() => void) | undefined;

    const syncSlot = () => {
      if (!this.instance) return;
      if (!disconnect) {
        disconnect = connectPart(record, el);
      }
      const shown = isPresent(record);
      const computed = { ...partAttrs(record) };

      if (usesRoving && computed.tabindex === undefined) {
        const roving = (
          record.api as
            | { roving?: { tabIndex?: (state: unknown, part: Part) => string } }
            | undefined
        )?.roving;
        if (typeof roving?.tabIndex === 'function') {
          computed.tabindex = roving.tabIndex(this.instance.get(), record);
        }
      }

      if (shown) {
        if (computed.hidden === undefined && conditional(record)) {
          el.removeAttribute('hidden');
        }
        applyAttrs(el, computed, this.#channel);
        if (!unbind) {
          unbind = bindPart(record, el);
          if (usesRoving && !hasCustomBind) {
            const roving = (
              record.api as
                | { roving?: { bind?: (target: HTMLElement, part: Part) => (() => void) | void } }
                | undefined
            )?.roving;
            const cleanup = roving?.bind?.(el, record);
            if (typeof cleanup === 'function') rovingUnbind = cleanup;
          }
        }
      } else {
        if (unbind) {
          applyAttrs(el, computed, this.#channel);
          rovingUnbind?.();
          rovingUnbind = undefined;
          unbind();
          unbind = undefined;
        }
        if (!el.hasAttribute('hidden')) {
          el.setAttribute('hidden', '');
        }
      }
    };

    const unsub = subscribePart(record, () => syncSlot());
    syncSlot();

    const cleanup = () => {
      unsub();
      rovingUnbind?.();
      rovingUnbind = undefined;
      unbind?.();
      unbind = undefined;
      disconnect?.();
      disconnect = undefined;
      releaseAttrs(el, this.#channel);
      this.#mounted.delete(mountKey);
    };

    this.#mounted.set(mountKey, {
      slot,
      el,
      record,
      sync: syncSlot,
      cleanup,
    });
    return cleanup;
  }

  _bindExistingChildren(): void {
    if (!this.instance || typeof document === 'undefined') return;

    if (this.itemSelector) {
      const slotName = inferItemSlotName(
        this.primitive as PrimitiveLike<Record<string, unknown>>,
        this.options.itemSlot
      );
      if (slotName && this.#hasSlot(slotName)) {
        const items = Array.from(this.host.querySelectorAll<HTMLElement>(this.itemSelector));
        for (const el of items) {
          const props = this.options.getItemProps
            ? this.options.getItemProps(el)
            : extractElementProps(el);
          this.mountSlot(slotName, el, props);
        }
      }
    }

    if (this.options.slots) {
      for (const [slotName, binding] of Object.entries(this.options.slots)) {
        if (!this.#hasSlot(slotName)) continue;
        const selector = typeof binding === 'string' ? binding : binding.selector;
        const getProps = typeof binding === 'string' ? undefined : binding.props;
        for (const el of Array.from(this.host.querySelectorAll<HTMLElement>(selector))) {
          const props = getProps ? getProps(el) : extractElementProps(el);
          this.mountSlot(slotName, el, props);
        }
      }
    }

    for (const el of Array.from(this.host.querySelectorAll<HTMLElement>('[data-slot]'))) {
      const slotName = el.getAttribute('data-slot');
      if (!slotName || !this.#hasSlot(slotName)) continue;
      this.mountSlot(slotName, el, extractElementProps(el));
    }

    this._syncSlotAttributes();
  }

  sync(): void {
    this._syncSlotAttributes();
  }

  _syncSlotAttributes(): void {
    if (!this.instance) return;
    for (const entry of this.#mounted.values()) {
      entry.sync();
    }
  }
}

export interface ChoicePrimitiveOptions<TValue extends string | number = number> {
  /** Primitive name used for `data-slot` prefixes and agent snapshot names. */
  name: string;
  /** Item slot name (default: `'item'`). */
  slot?: string;
  /** Value coercion type (default: `'number'`). */
  valueType?: 'number' | 'string';
  /** Fallback default value when none is supplied by host options. */
  defaultValue?: TValue;
  /** ARIA role on the root slot (default: `'radiogroup'`). */
  role?: 'radiogroup' | 'tablist' | 'listbox' | 'toolbar' | 'group';
  /** ARIA role on each item slot (default: `'radio'`). */
  itemRole?: 'radio' | 'tab' | 'option' | 'button';
  /** Arrow-key roving orientation (default: `'horizontal'`). */
  orientation?: RovingOrientation;
  /** Whether arrow navigation wraps around at ends (default: `true`). */
  loop?: boolean;
  /** Whether arrow-key focus movement also selects the item (default: `true`). */
  selectOnMove?: boolean;
  /** Extra attributes derived from state for the root element. */
  rootAttrs?: (state: { value: TValue; focused: string | null }) => Attrs;
  /** Extra attributes derived from state and item value for each item element. */
  itemAttrs?: (
    state: { value: TValue; focused: string | null },
    itemValue: TValue,
    key: string
  ) => Attrs;
}

/**
 * Concise builder for single-value roving selection primitives (star ratings,
 * segmented controls, filter bars, tab lists) powered by `@ui-sdk/core`.
 */
export function defineChoicePrimitive<TValue extends string | number = number>(
  config: ChoicePrimitiveOptions<TValue>
): Primitive {
  const slotName = config.slot ?? 'item';
  const valueType = config.valueType ?? 'number';
  const fallbackValue = (config.defaultValue ?? (valueType === 'number' ? 0 : '')) as TValue;
  const role = config.role ?? 'radiogroup';
  const itemRole = config.itemRole ?? 'radio';
  const orientation = config.orientation ?? 'horizontal';
  const loop = config.loop ?? true;
  const selectOnMove = config.selectOnMove ?? true;
  const checkedAttr = itemRole === 'tab' || itemRole === 'option' ? 'aria-selected' : 'aria-checked';

  const parseKey = (key: string): TValue =>
    (valueType === 'number' ? Number(key) : key) as TValue;

  type ChoiceOptions = {
    value?: TValue;
    defaultValue?: TValue;
    onValueChange?: (value: TValue, details: { reason: string; event?: Event }) => void;
  };
  type ChoiceState = { value: TValue; focused: string | null };

  return definePrimitive({
    name: config.name,
    options: {
      value: valueType,
      defaultValue: valueType,
      onValueChange: 'callback',
    },
    state: (options: ChoiceOptions): ChoiceState => ({
      value: (options.value ?? options.defaultValue ?? fallbackValue) as TValue,
      focused: null,
    }),
    sync: (options: ChoiceOptions) =>
      options.value !== undefined ? { value: options.value } : {},
    api: (context) => {
      const change = createChange(context);
      const roving = createRovingFocus(context, {
        slot: slotName,
        key: 'focused',
        orientation: () => orientation,
        loop: () => loop,
        remember: false,
        preferred: (item) => String(item.key) === String(context.store.get().value),
      });
      const setValue = (value: TValue, detailsOrEvent?: { reason?: string; event?: Event } | Event) => {
        const isEvent =
          typeof Event !== 'undefined' && detailsOrEvent instanceof Event;
        const reason = isEvent
          ? 'item-press'
          : ((detailsOrEvent as { reason?: string } | undefined)?.reason ?? 'script');
        const event = isEvent
          ? detailsOrEvent
          : (detailsOrEvent as { event?: Event } | undefined)?.event;
        change('value', value, { reason, event });
      };

      return {
        roving,
        setValue,
        rate: setValue,
        keydown(event: KeyboardEvent, el: HTMLElement) {
          const moved = roving.keydown(event, el);
          if (moved && selectOnMove) {
            change('value', parseKey(moved.key), {
              reason: 'list-navigation',
              event,
            });
          }
        },
      };
    },
    slots: (slot) => ({
      root: slot({
        attrs: (state) => ({
          role,
          ...config.rootAttrs?.(state),
        }),
      }),
      [slotName]: slot<{ value: string }>({
        props: { value: 'string' },
        role: () => itemRole,
        roles: [itemRole],
        focus: 'roving',
        press: ({ api, key }, event) => api.setValue(parseKey(key), event),
        attrs: (state, part) => {
          const itemValue = parseKey(part.key);
          return {
            [checkedAttr]: String(state.value === itemValue),
            tabindex: part.api.roving.tabIndex(state, part),
            ...config.itemAttrs?.(state, itemValue, part.key),
          };
        },
        bind: (el, part) => part.api.roving.bind(el, part),
        on: {
          keydown: (event, { el, api }) => {
            if (el) api.keydown(event, el);
          },
        },
      }),
    }),
    agent: { actions: ['setValue'], closed: true },
  }) as unknown as Primitive;
}

export interface DisclosurePrimitiveOptions {
  /** Primitive name used for `data-slot` prefixes and agent snapshot names. */
  name: string;
  /** Default open state when uncontrolled (default: `false`). */
  defaultOpen?: boolean;
  /** Extra attributes derived from state for the root element. */
  rootAttrs?: (state: { open: boolean }) => Attrs;
  /** Extra attributes derived from state for the trigger element. */
  triggerAttrs?: (state: { open: boolean }) => Attrs;
  /** Extra attributes derived from state for the content element. */
  contentAttrs?: (state: { open: boolean }) => Attrs;
}

/**
 * Concise builder for custom disclosure, collapsible, or expandable panel primitives
 * powered by `@ui-sdk/core`.
 */
export function defineDisclosurePrimitive(config: DisclosurePrimitiveOptions): Primitive {
  const defaultOpen = config.defaultOpen ?? false;

  type DisclosureOptions = {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean, details: { reason: string; event?: Event }) => void;
  };
  type DisclosureState = { open: boolean };

  return definePrimitive({
    name: config.name,
    controlled: ['open'],
    options: {
      open: 'boolean',
      defaultOpen: 'boolean',
      onOpenChange: 'callback',
    },
    state: (options: DisclosureOptions): DisclosureState => ({
      open: Boolean(options.open ?? options.defaultOpen ?? defaultOpen),
    }),
    sync: (options: DisclosureOptions) =>
      options.open !== undefined ? { open: Boolean(options.open) } : {},
    api: (context) => {
      const change = createChange(context);
      const setOpen = (next: boolean, event?: Event) => {
        change('open', Boolean(next), { reason: 'trigger-press', event });
      };
      return {
        setOpen,
        open: (event?: Event) => setOpen(true, event),
        close: (event?: Event) => setOpen(false, event),
        toggle: (event?: Event) => setOpen(!context.store.get().open, event),
      };
    },
    slots: (slot) => ({
      root: slot({
        attrs: (state) => ({
          'data-state': state.open ? 'open' : 'closed',
          ...config.rootAttrs?.(state),
        }),
      }),
      trigger: slot({
        role: 'button',
        focus: { none: 'Native button element inside or on trigger owns focus.' },
        press: ({ api }, event) => api.toggle(event),
        attrs: (state, { id }) => ({
          'aria-expanded': String(state.open),
          'aria-controls': `${id}-content`,
          'data-state': state.open ? 'open' : 'closed',
          ...config.triggerAttrs?.(state),
        }),
      }),
      content: slot({
        present: (state) => state.open,
        attrs: (state, { id }) => ({
          id: `${id}-content`,
          'data-state': state.open ? 'open' : 'closed',
          ...config.contentAttrs?.(state),
        }),
      }),
    }),
    agent: { actions: ['setOpen', 'open', 'close', 'toggle'] },
  }) as unknown as Primitive;
}

export interface TogglePrimitiveOptions {
  /** Primitive name used for `data-slot` prefixes and agent snapshot names. */
  name: string;
  /** Default pressed state when uncontrolled (default: `false`). */
  defaultPressed?: boolean;
  /** ARIA role on the toggle control (default: `'button'`). */
  role?: 'button' | 'switch' | 'checkbox';
  /** Extra attributes derived from state for the root/control element. */
  rootAttrs?: (state: { pressed: boolean }) => Attrs;
}

/**
 * Concise builder for binary toggle, switch, or checkbox primitives powered by `@ui-sdk/core`.
 */
export function defineTogglePrimitive(config: TogglePrimitiveOptions): Primitive {
  const defaultPressed = config.defaultPressed ?? false;
  const role = config.role ?? 'button';
  const stateAttr = role === 'button' ? 'aria-pressed' : 'aria-checked';

  type ToggleOptions = {
    pressed?: boolean;
    defaultPressed?: boolean;
    onPressedChange?: (pressed: boolean, details: { reason: string; event?: Event }) => void;
  };
  type ToggleState = { pressed: boolean };

  return definePrimitive({
    name: config.name,
    controlled: ['pressed'],
    options: {
      pressed: 'boolean',
      defaultPressed: 'boolean',
      onPressedChange: 'callback',
    },
    state: (options: ToggleOptions): ToggleState => ({
      pressed: Boolean(options.pressed ?? options.defaultPressed ?? defaultPressed),
    }),
    sync: (options: ToggleOptions) =>
      options.pressed !== undefined ? { pressed: Boolean(options.pressed) } : {},
    api: (context) => {
      const change = createChange(context);
      const setPressed = (next: boolean, event?: Event) => {
        change('pressed', Boolean(next), { reason: 'trigger-press', event });
      };
      return {
        setPressed,
        toggle: (event?: Event) => setPressed(!context.store.get().pressed, event),
      };
    },
    slots: (slot) => ({
      root: slot({
        role: () => role,
        roles: [role],
        focus: { none: 'Host or control element owns focus.' },
        press: ({ api }, event) => api.toggle(event),
        attrs: (state) => ({
          [stateAttr]: String(state.pressed),
          'data-state': state.pressed ? 'on' : 'off',
          ...config.rootAttrs?.(state),
        }),
      }),
    }),
    agent: { actions: ['setPressed', 'toggle'] },
  }) as unknown as Primitive;
}

export interface TabsPrimitiveOptions {
  /** Primitive name used for `data-slot` prefixes and agent snapshot names. */
  name: string;
  /** Fallback default active tab value when uncontrolled (default: `''`). */
  defaultValue?: string;
  /** Arrow-key roving orientation (default: `'horizontal'`). */
  orientation?: RovingOrientation;
  /** Whether arrow navigation wraps around ends (default: `true`). */
  loop?: boolean;
  /** Whether arrow-key focus movement automatically activates the tab (default: `true`). */
  activateOnMove?: boolean;
  /** Extra attributes derived from state for the root element. */
  rootAttrs?: (state: { value: string; focused: string | null }) => Attrs;
  /** Extra attributes derived from state and tab key for each `tab` slot. */
  tabAttrs?: (state: { value: string; focused: string | null }, value: string) => Attrs;
  /** Extra attributes derived from state and panel key for each `panel` slot. */
  panelAttrs?: (state: { value: string; focused: string | null }, value: string) => Attrs;
}

/**
 * Concise builder for coordinated `tablist`, `tab`, and `tabpanel` primitives powered by `@ui-sdk/core`.
 */
export function defineTabsPrimitive(config: TabsPrimitiveOptions): Primitive {
  const defaultValue = config.defaultValue ?? '';
  const orientation = config.orientation ?? 'horizontal';
  const loop = config.loop ?? true;
  const activateOnMove = config.activateOnMove ?? true;

  type TabsOptions = {
    value?: string;
    defaultValue?: string;
    onValueChange?: (value: string, details: { reason: string; event?: Event }) => void;
  };
  type TabsState = { value: string; focused: string | null };

  return definePrimitive({
    name: config.name,
    options: {
      value: 'string',
      defaultValue: 'string',
      onValueChange: 'callback',
    },
    state: (options: TabsOptions): TabsState => ({
      value: options.value ?? options.defaultValue ?? defaultValue,
      focused: null,
    }),
    sync: (options: TabsOptions) =>
      options.value !== undefined ? { value: options.value } : {},
    api: (context) => {
      const change = createChange(context);
      const roving = createRovingFocus(context, {
        slot: 'tab',
        key: 'focused',
        orientation: () => orientation,
        loop: () => loop,
        remember: false,
        preferred: (tab) => tab.key === context.store.get().value,
      });
      const setValue = (value: string, detailsOrEvent?: { reason?: string; event?: Event } | Event) => {
        const isEvent =
          typeof Event !== 'undefined' && detailsOrEvent instanceof Event;
        const reason = isEvent
          ? 'item-press'
          : ((detailsOrEvent as { reason?: string } | undefined)?.reason ?? 'script');
        const event = isEvent
          ? detailsOrEvent
          : (detailsOrEvent as { event?: Event } | undefined)?.event;
        change('value', value, { reason, event });
      };
      return {
        roving,
        setValue,
        select: setValue,
        keydown(event: KeyboardEvent, el: HTMLElement) {
          const moved = roving.keydown(event, el);
          if (moved && activateOnMove) {
            change('value', moved.key, {
              reason: 'list-navigation',
              event,
            });
          }
        },
      };
    },
    slots: (slot) => ({
      root: slot({
        attrs: (state) => ({
          role: 'tablist',
          'aria-orientation': orientation,
          ...config.rootAttrs?.(state),
        }),
      }),
      tab: slot<{ value: string }>({
        props: { value: 'string' },
        role: 'tab',
        focus: 'roving',
        press: ({ api, key }, event) => api.setValue(key, event),
        attrs: (state, part) => {
          const active = state.value === part.key;
          return {
            id: `${part.id}-tab-${part.key}`,
            'aria-selected': String(active),
            'aria-controls': `${part.id}-panel-${part.key}`,
            'data-state': active ? 'active' : 'inactive',
            tabindex: part.api.roving.tabIndex(state, part),
            ...config.tabAttrs?.(state, part.key),
          };
        },
        bind: (el, part) => part.api.roving.bind(el, part),
        on: {
          keydown: (event, { el, api }) => {
            if (el) api.keydown(event, el);
          },
        },
      }),
      panel: slot<{ value: string }>({
        props: { value: 'string' },
        role: 'tabpanel',
        present: (state, part) => state.value === part.key,
        attrs: (state, part) => {
          const active = state.value === part.key;
          return {
            id: `${part.id}-panel-${part.key}`,
            'aria-labelledby': `${part.id}-tab-${part.key}`,
            'data-state': active ? 'active' : 'inactive',
            ...config.panelAttrs?.(state, part.key),
          };
        },
      }),
    }),
    agent: { actions: ['setValue'], closed: true },
  }) as unknown as Primitive;
}
