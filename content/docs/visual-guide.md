---
title: Visual architecture guide
description: Zoom between colored blocks, file blueprints, and real code to explore how Lithono layouts, pages, fragments, and component trios fit together.
section: Get started
---

Lithono organizes every route and component around three plain file roles: `.html` for structure, `.css` for styles, and `.ts` for server or browser behavior.

## Four building blocks

1. **Layout shell (`src/pages/layout.*`)** — wraps every page in shared navigation and chrome. Its `layout.html` places `<slot></slot>` where the active page renders and keeps its DOM alive across route transitions.
2. **Page route (`src/pages/books/[slug]/page.*`)** — owns one URL. `page.ts` runs its `loader()` and `actions` strictly on the server and passes plain JSON as `data.*` into `page.html`.
3. **HTML/CSS Light-DOM component (`src/components/ui/book-badge/*`)** — `.html` + `.css` with no `.ts` file. Auto-generates a Light-DOM `LithonoElement` with `static hydrate = false` so it renders on the server with zero browser JavaScript.
4. **Component trio (`src/components/stock-counter/*`)** — `.ts` + `.html` + `.css` compiled into one light-DOM Lit element. Renders on the server first, then hydrates in the browser for local state (`this.quantity`) and events (`@click`).

## How components compile

Every component under `src/components/**/<tag>/` — whether written as a **full trio** (`.ts + .html + .css`), a **single-file `.ts`** with inline `render()`, or **HTML + CSS only** (no `.ts`) — compiles into the same thing: a real Light-DOM `LithonoElement` registered under its globally unique tag name.

## How Lithono assembles a request

1. **Stays on the server:** `layout.ts` and `page.ts` execute loaders and actions and never enter the browser bundle.
2. **Server HTML + combined CSS:** Templates render complete HTML on the server, render static Light-DOM components like `<book-badge>` with zero JS, and collect route/component CSS once.
3. **Hydrated browser island:** Only interactive elements like `<stock-counter>` ship client JavaScript—Lithono attaches `stock-counter.html` as `StockCounter.prototype.render()` and hydrates clicks in place.

## Embedding in documentation

The interactive explorer is a reusable Lit custom element (`<lithono-visual-guide>`) that accepts `zoom`, `focus`, `view`, `layers`, `compact`, and `controls` attributes. Open `/docs/visual-guide` in a browser to use the full-width zoom slider, focus spotlight, HTML/CSS/TS layer toggles, and Source vs. How It Builds toggle.
