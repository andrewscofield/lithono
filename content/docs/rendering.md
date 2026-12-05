---
title: Rendering and selective loading
description: Stream the layout and page shell, render HTML batches, consume structured values, and choose how elements hydrate.
section: Learn Lithono
---

Server rendering and browser interactivity are separate responsibilities. A page can arrive as useful HTML and then enhance selected regions.

## What SSR currently means

The first part of a streamed response contains the rendered layouts and page, including headings, controls, region targets and the ordinary hydration data. Lithono waits for middleware, ordinary layout and page loaders, and the initial Lit render before sending that shell. Resolve authorization, redirects and HTTP status here.

To take slow work off the path to the shell, return `defer(signal => loadDetail(signal))` from the page loader. Writing `await loadDetail(signal)` in the loader makes the shell wait. Lithono renders each HTML yield as a unit, so a producer that yields twenty cards at a time lets the first twenty arrive while the next batch is pending.

Compatible shadow components can emit declarative shadow roots. Browser-only integrations need meaningful fallback content and explicit client registration.

```lithono-visual zoom="blueprint" view="built" compact
```

## Streaming a list and a map

In `page.ts`, return a finite async iterable with `streamValues`. Use `defer` for a single delayed value. Each top-level streamed field has a matching entry in the page's `regions` export. The HTML region receives a Lit template for one yield. A value region sends JSON-compatible data to the component that owns it.

```ts
import { defer, html, htmlRegion, streamValues, valueRegion } from 'lithono';

type Place = { id: string; name: string; lat: number; lng: number };
type Point = Pick<Place, 'id' | 'lat' | 'lng'>;

export const regions = {
  places: htmlRegion((batch: Place[]) => batch.map(place =>
    html`<article><a href=${'/places/' + encodeURIComponent(place.id)}>${place.name}</a></article>`
  ), () => html`<p role="alert">The remaining places could not be loaded.</p>`),
  points: valueRegion<Point[]>(() => html`<p role="alert">Map data is unavailable.</p>`),
};

export async function loader(ctx) {
  const workspace = await requireWorkspace(ctx);
  return {
    title: workspace.name,
    places: streamValues(signal => listPlaceBatches(workspace, signal)),
    points: defer(signal => loadCoordinates(workspace, signal)),
  };
}
```

Keep the targets in the initial `page.html`. Give a value consumer a fallback a visitor can use while its JavaScript loads.

```html
<h1>${data.title}</h1>
<div data-lithono-region="places">
  <p data-lithono-placeholder>Loading places…</p>
</div>
<place-map data-lithono-region="points">Coordinates for these places appear on the map.</place-map>
```

Call `subscribeValues<Point[]>(element, onValue, onReset)` from `lithono/client` when the component connects in the browser. It drains values queued for that element before upgrade. Call the returned function when disconnecting. The owner can replace a snapshot, append points or merge records by ID. The optional reset callback runs when a new response first reaches the target. The listings showcase uses this contract with MapLibre.

Yield order is stable within each producer. Independent regions can finish in any order. Errors render inside the affected region and earlier HTML stays usable. Keep an HTML target stable and let the framework own the batches inside it. Interactive custom elements inside those batches should receive their initial inputs through attributes. Values and errors are scoped to the latest navigation or refresh. A producer that waits on I/O should forward its signal to that operation so cancellation can interrupt the wait.

## Choose the DOM shape for HTML batches

By default, JavaScript inserts the rendered elements directly into the region. If a yield produces three `<article>` elements, all three match `.places > article` and participate directly in the parent grid. Lithono keeps one pair of comment nodes per target to locate and clear its streamed content on refresh. Comments do not count as CSS children. An authored placeholder stays in the target and receives `hidden` once HTML arrives.

```html
<div class="places" data-lithono-region="places"></div>
```

To style or animate each batch as a group, add the boolean attribute `data-lithono-batch-wrapper` to that target. Each HTML yield then gets one `<div data-lithono-batch>`. A local error view uses the same placement. Style the wrapper with ordinary CSS. Omit the attribute for lists, table bodies, and other elements whose direct children have a required tag. Other targets on the page keep their own choice. A structured value goes directly to its subscriber in either mode.

```html
<div class="places" data-lithono-region="places" data-lithono-batch-wrapper></div>
```

## What arrives on each request

| Request | First part | Later parts |
| --- | --- | --- |
| Direct visit | An HTML document shell with the route and layout markup | Readable HTML deliveries follow the shell. The bootstrap moves the parsed nodes into their named targets as they arrive and removes the transport elements. With JavaScript off, visitors can read and follow links in the deliveries at their position after the shell. |
| Enhanced navigation to a different page | A frame with the destination shell. The router installs the changed outlet and retains shared layouts. | HTML and value frames update the active page as each is ready. |
| Enhanced GET refresh of a hydrated page | A frame with the new ordinary loader data | Frames update the existing targets. A new response clears the previous streamed contents of a target when its first frame arrives. |
| Action response with an embedded JSON refresh | One completed JSON response | The server collects region updates into the action response. |

Structured values require a JavaScript consumer. For a usable no-JavaScript experience, put readable content or a link in that region's initial template.

## See the shell before the first result

For a local timing check, put a temporary delay *inside* a deferred producer. Keep the page heading and target in the shell. This example makes the ordering visible even on localhost.

```ts
export const regions = {
  detail: htmlRegion((message: string) => html`<p>${message}</p>`),
};

export function loader() {
  return {
    detail: defer(async () => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return 'Detail has arrived';
    }),
  };
}
```

Open a page containing `<div data-lithono-region="detail"></div>` directly, then follow a link to it from another route. The heading should appear during the delay. For a wire-level check, run `curl -NsS http://localhost:5173/your-route`. To inspect enhanced navigation, add `-H 'Accept: application/vnd.lithono.stream+ndjson'`. The first line of the enhanced response contains the shell. The detail and completion frames follow.

## Page hydration is a choice

```ts title="A reading page"
export const hydrate = false;
```

This disables hydration of the page component. It does **not** disable the shared router or promise a zero-JavaScript document. Selected child elements may still need client definitions.

Use page hydration when bindings must respond to refreshed loader data or page-level interactions. Static reading pages can remain server-owned while a small child element adds copying or another isolated behavior.

## Hydration transfers responsibility

Hydration adopts existing server markup so the renderer can update it. It should preserve the region's ownership contract rather than invent a second owner.

A cross-route transition can replace a changed outlet. A same-page hydrated refresh should update existing bindings. These are different operations; test node identity and unsaved inputs when the distinction matters.

## Select heavy modules deliberately

A map or editor need not be loaded just because the application contains a route that uses it. Use route-specific registration or explicit dynamic imports, and provide loading/error recovery where loading can fail.

The component directory starts ordinary interactive previews automatically. Manual activation is an explicit example mode, not the required default application experience.

## Inspect browser output

Lithono preserves readable JavaScript and CSS in production. You can inspect emitted modules and source maps rather than treating minified bundles as the only supported output.

The build also writes compiler inspection material under `dist/inspect`. Distinguish generated template code before Vite resolution from the actual browser module loaded by a running application.

Readable output does not mean every source file is copied unchanged. TypeScript is compiled, templates become render functions, imports are resolved, and server-only code is separated.

## Documentation code blocks

The docs compile Markdown and highlight code on the server/build side. The response includes the language, filename, and highlighted code. A small `docs-code` custom element adds copying without re-rendering that code.

The browser receives both light and dark syntax colors as CSS variables. It never downloads Shiki to highlight an article.

See [the lab](/lab) for ownership and loading experiments, and [deployment](/docs/deployment) for output packaging.
