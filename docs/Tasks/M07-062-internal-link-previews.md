---
status: done
type: feature
milestone: M07
release: "0.1.20"
owner_layer: web
coverage:
  - markdown
  - ui-smoke
created: 2026-11-03
updated: 2026-12-09
---
# M07-062 Preview internal pages on hover

## Goal

Preview internal pages on hover.

## Scope

Delayed internal-link preview shows title, properties and a plain content excerpt through existing page API, ignores external links and discards stale requests.

A link to a heading (`Page.md#heading` or `#heading`) titles the card `Page › Heading` and takes the excerpt from that heading's section, subsections included; an unknown anchor falls back to the page preview. The card background uses the `--popover` theme token, which was missing from the theme during 0.1.20 QA and left the card transparent.

## Out Of Scope

Mobile work, database block drops, and backlog items below that cutoff.

## Owner Layer

web

## Dependencies

Existing ProseMirror document, Markdown save boundary and runtime page API.

## Test Coverage

- [x] Preview resolution, async lifecycle, properties and excerpt interaction tests.
- [x] Anchor decoding, section-scoped excerpts (duplicates, empty sections, beyond the page excerpt limit) and the anchored card title.
- [x] Every `hsl(var(--token))` used by web sources is defined by the theme.

## Implementation Notes

Part of the 0.1.20 desktop editor release.

## Done When

The scoped behavior works, required coverage passes, and integrated release checks pass.
