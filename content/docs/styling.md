---
title: Styling overview
description: Write ordinary CSS in page and component trios with automatic native @scope isolation, global layout sheets, and Light-DOM utility support.
section: Styling
---

Lithono automatically scopes styles written in page, component, and HTML-fragment trios using native CSS `@scope` donut scoping, while keeping `layout.css` and shared stylesheets global. You write clean, ordinary CSS with zero custom syntax or hashed class-name clutter.

## Automatic `@scope` for trios

By default, sibling `.css` files for `page.css`, `error.css`, `not-found.css`, component trios (`.ts + .html + .css` or `.ts + .css`), HTML-only components, and inline HTML+CSS fragments are automatically wrapped at compile time in a native CSS donut scope:

```css title="src/components/task-card/task-card.css (what you write)"
:scope {
  display: flex;
  gap: var(--space-4);
}

.title {
  margin: 0;
  font-size: 1.15rem;
}

h2 {
  font-weight: 700;
}
```

At build and SSR time, Lithono stamps a single `data-lithono-scope` attribute on the component or page host element and wraps the stylesheet in:

```css title="Compiled output"
@scope (task-card) to ([data-lithono-scope] > *) {
  :scope {
    display: flex;
    gap: var(--space-4);
  }

  .title {
    margin: 0;
    font-size: 1.15rem;
  }

  h2 {
    font-weight: 700;
  }
}
```

- **Host-inclusive donut boundary**: The `to ([data-lithono-scope] > *)` limit isolates nested scoped components' internal DOM while still allowing a parent to style a child component's outer host element (such as layout, `display`, `margin`, or `[hidden]`).
- **Zero specificity inflation**: Unlike per-element hash classes, `@scope` adds `(0, 0, 0)` specificity, so global utility classes and design tokens compose predictably.
- **No attribute noise**: Only the host element (or the root element of an inline fragment, with `data-lithono-scope="<tag>"`) carries the marker. Inner elements stay completely clean.

## Global styles live in `layout.css`

`layout.css`, `src/styles/**/*.css`, and `@import`ed external stylesheets are **never** wrapped in `@scope`. A parent layout is the right place for shared tokens, base resets, and utility classes:

```css title="src/pages/layout.css"
@import '../styles/theme.css';
@import '../styles/shell.css';
@import '../styles/code.css';
```

Because Lithono renders in Light DOM by default, global utility classes (`.relative`, `.btn`, Tailwind utilities) defined in `layout.css` or shared sheets work inside every page and component.

## Escape hatches with pure native CSS

When you need a rule inside a scoped trio stylesheet to break out of its donut boundary, write a standard top-level `@scope` block. Lithono leaves author-written top-level `@scope` blocks unwrapped in source order:

```css title="src/components/modal-dialog/modal-dialog.css"
/* Automatically wrapped in @scope (modal-dialog) to ([data-lithono-scope] > *) */
.panel {
  padding: var(--space-5);
}

/* Left unwrapped — targets the document globally */
@scope (:root) {
  body.modal-open {
    overflow: hidden;
  }
}

/* Left unwrapped — styles inside modal-dialog AND cascades into child components */
@scope (modal-dialog) {
  button {
    font-family: inherit;
  }
}
```

Top-level `@charset`, `@import`, and `@namespace` statements are automatically hoisted above the `@scope` wrapper, while `@keyframes`, `@font-face`, `@property`, and statement-form `@layer` declarations stay unwrapped in place with their names untouched.

## Choose Shadow DOM when you need a hard boundary

Shadow DOM creates a strict runtime encapsulation boundary. Document-level selectors and global utilities cannot style internal nodes directly. Theme shadow-DOM custom elements through inherited CSS variables, exposed `::part` hooks, and component-owned `static styles`.

Light DOM with automatic `@scope` gives you component exclusivity while keeping document composition and utility classes straightforward.

## Optional styling tools

| Tool | Status and role |
| --- | --- |
| Plain CSS | Default examples, automatic `@scope` on trios, and shared design tokens |
| Tailwind CSS | Optional Vite integration; see [the Tailwind recipe](/docs/tailwind) |
| CSS Modules | Vite has support, though trio `@scope` handles most isolation natively |
| Component libraries | Verify each component's registration, styles, SSR mode, and accessibility behavior |

## Build a cohesive system

Consistency comes from shared decisions: tokens, typography, spacing, fields, tables, statuses, and interaction states. Follow [the design-system guide](/docs/design-system), [dark mode](/docs/dark-mode), and [Tailwind integration](/docs/tailwind) for concrete approaches.

## Production CSS policy

`inline: 'styles'` inlines whole associated sheets once. `inline: 'none'` uses stylesheet links. The names `critical` and `all` are compatibility aliases rather than critical-CSS extraction algorithms. Both modes deliver identical `@scope`-wrapped CSS in development and production.

See [configuration](/docs/reference-config) for the complete option contract.
