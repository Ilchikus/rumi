---
status: accepted
areas:
  - editor
  - web
  - files
impact: medium
created: 2026-11-03
updated: 2026-12-09
---
# Derive The Document Outline In The Frontend

## Decision

The table of contents is an accessible live navigation panel derived from the current ProseMirror
headings. It never inserts or maintains a TOC block in Markdown. It includes unsaved heading edits.

Heading fragments use lowercase Unicode heading text, punctuation removal, whitespace converted to
hyphens, and numeric suffixes for duplicates and collisions. Empty headings use `section`.
Heading IDs are derived DOM attributes, never required IDs in files. Heading renames naturally change
their anchor; cross-file repair of heading renames is outside this release.

The outline is an **On this page** dropdown in the workspace header, placed before the page actions
menu so the header keeps two controls on each side of the address bar. Headings are indented by
level relative to the page's shallowest heading, with one vertical guide per nesting level like
editor list guides. The control is disabled when the page has no
headings and absent without an open page editor; the outline is not rendered inside the page. The
editor reports its outline to the header through a callback rather than shared global state, so the
read-only Trash preview never drives it.

Opening a fragment reveals the heading's collapsed ancestors and scrolls it into view without
changing document content. The app tells the editor to navigate only once the routed page is on
screen, so the page being left never jumps to (or expands) a heading of its own. Back and Forward
between entries of the same page that differ only by fragment keep the open page instead of
reloading it, so unsaved edits are never replaced by the saved copy. Same-page links, cross-page links, new-tab URLs and cold deep links use
the same fragment format.

Markdown table widths are also presentation state. The existing ProseMirror resizing attributes
retain the actual widths, and browser-local storage scopes them by workspace, page, table header
text and occurrence. This does not add source metadata or a runtime API. Widths follow ordinary
in-page text editing; changing table identity externally can forget this personal layout.

## Why

Navigation should stay current without creating source churn. Content remains portable, while the
browser owns personal layout, as it already does for heading collapse and database table widths.

A future explicit export action may generate a portable Markdown TOC if users need it.
