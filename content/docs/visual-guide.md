---
title: Visual architecture guide
description: Zoom between colored blocks, file blueprints, and real code to explore how Lithono layouts, pages, fragments, and component trios fit together.
section: Get started
---

Lithono organizes every route and component around three plain file roles: `.html` for structure, `.css` for styles, and `.ts` for server or browser behavior.

## Four building blocks

1. **Layout shell (`src/pages/layout.*`)** — wraps every page in shared navigation and chrome. Its `layout.html` places `<slot></slot>` where the active page renders and keeps its DOM alive across route transitions.
2. **Page route (`src/pages/books/[slug]/page.*`)** — owns one URL. `page.ts` runs its `loader()` and `actions` strictly on the server and passes plain JSON as `data.*` into `page.html`.
3. **HTML/CSS fragment (`src/components/book-badge/*`)** — `.html` + `.css` with no `.ts` file. Inlined directly into `page.html` at compile time with zero browser JavaScript.
4. **Component trio (`src/components/stock-counter/*`)** — `.ts` + `.html` + `.css` compiled into one light-DOM Lit element. Renders on the server first, then hydrates in the browser for local state (`this.quantity`) and events (`@click`).

## How Lithono assembles a request

1. **Stays on the server:** `layout.ts` and `page.ts` execute loaders and actions and never enter the browser bundle.
2. **Server HTML + combined CSS:** Templates render complete HTML on the server, inline zero-JS fragments like `<book-badge>`, and collect route/component CSS once.
3. **Hydrated browser island:** Only interactive trios like `<stock-counter>` ship client JavaScript—Lithono attaches `stock-counter.html` as `StockCounter.prototype.render()` and hydrates clicks in place.

## Embedding in documentation

The interactive explorer is a reusable Lit custom element (`<lithono-visual-guide>`) that accepts `zoom`, `focus`, `view`, `layers`, `compact`, and `controls` attributes. Open `/docs/visual-guide` in a browser to use the full-width zoom slider, focus spotlight, HTML/CSS/TS layer toggles, and Source vs. How It Builds toggle.
