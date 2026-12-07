import { tagFromModuleId } from '../element-id.ts';

const SKIP_STATICS = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

type SsrRegistryTarget = CustomElementRegistry & {
  __definitions?: Map<string, { ctor: CustomElementConstructor; observedAttributes: string[] }>;
  __reverseDefinitions?: Map<CustomElementConstructor, string>;
  __pendingWhenDefineds?: Map<string, { resolve: (ctor: CustomElementConstructor) => void }>;
};

function assignDescriptors(from: object, to: object, skip: Set<string>): void {
  for (const key of Object.getOwnPropertyNames(from)) {
    if (skip.has(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(from, key);
    if (!desc) continue;
    try {
      Object.defineProperty(to, key, desc);
    } catch {
      // Some runtime-owned fields (Lit internals) are not configurable.
    }
  }
}

function replaceSsrCustomElement(
  registry: SsrRegistryTarget,
  tag: string,
  ctor: CustomElementConstructor,
  existing: CustomElementConstructor
): boolean {
  if (registry.__definitions instanceof Map && registry.__reverseDefinitions instanceof Map) {
    registry.__reverseDefinitions.delete(existing);
    (ctor as CustomElementConstructor & { __localName?: string }).__localName = tag;
    const observedAttributes =
      (ctor as CustomElementConstructor & { observedAttributes?: string[] }).observedAttributes ??
      [];
    registry.__definitions.set(tag, { ctor, observedAttributes });
    registry.__reverseDefinitions.set(ctor, tag);
    registry.__pendingWhenDefineds?.get(tag)?.resolve(ctor);
    registry.__pendingWhenDefineds?.delete(tag);
    return true;
  }
  return false;
}

/** Register, or replace/update an already-defined tag (SSR HMR / browser). */
export function redefineCustomElement(tag: string, ctor: CustomElementConstructor): void {
  if (!tag.includes('-')) {
    throw new Error(`Lithono: cannot define ${ctor.name}; tag must contain a hyphen`);
  }
  const existing = customElements.get(tag);
  if (!existing) {
    customElements.define(tag, ctor);
    return;
  }
  if (existing === ctor) {
    return;
  }
  if (
    typeof document === 'undefined' &&
    replaceSsrCustomElement(customElements as SsrRegistryTarget, tag, ctor, existing)
  ) {
    return;
  }
  assignDescriptors(ctor.prototype, existing.prototype, new Set(['constructor']));
  assignDescriptors(ctor, existing, SKIP_STATICS);
}

export function defineFromFilename(tagOrUrl: string, ctor: CustomElementConstructor): void {
  const tag =
    tagOrUrl.includes('/') || tagOrUrl.includes('\\') ? tagFromModuleId(tagOrUrl) : tagOrUrl;
  redefineCustomElement(tag, ctor);
}
