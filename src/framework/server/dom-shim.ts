import {
  HTMLElement,
  Element,
  Event,
  CustomEvent,
  EventTarget,
  CSSStyleSheet,
  CustomElementRegistry,
  ariaMixinAttributes,
  ElementInternals,
  HYDRATE_INTERNALS_ATTR_PREFIX,
} from '@lit-labs/ssr-dom-shim';

/**
 * Installs minimal DOM globals required for SSR component rendering into the
 * target scope (default: globalThis). Compatible with WinterTC edge runtimes
 * (Cloudflare Workers, Vercel Edge, Fastly, Deno, Bun, Node.js) with zero
 * Node.js module dependencies.
 */
export function installGlobalDomShim(
  scope: Record<string, unknown> = globalThis as Record<string, unknown>
): void {
  const proc = (scope.process ??= { env: { NODE_ENV: 'production' } }) as {
    env?: Record<string, string>;
  };
  proc.env ??= { NODE_ENV: 'production' };
  proc.env.NODE_ENV ??= 'production';

  scope.HTMLElement ??= HTMLElement;
  scope.Element ??= Element;
  scope.Event ??= Event;
  scope.CustomEvent ??= CustomEvent;
  scope.EventTarget ??= EventTarget;
  scope.CSSStyleSheet ??= CSSStyleSheet;
  scope.customElements ??= new CustomElementRegistry();
}

installGlobalDomShim();

export {
  HTMLElement,
  Element,
  Event,
  CustomEvent,
  EventTarget,
  CSSStyleSheet,
  CustomElementRegistry,
  ariaMixinAttributes,
  ElementInternals,
  HYDRATE_INTERNALS_ATTR_PREFIX,
};
