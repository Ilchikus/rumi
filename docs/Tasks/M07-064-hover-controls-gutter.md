---
status: done
type: bug
milestone: M07
release: "0.1.20"
owner_layer: editor
coverage:
  - unit
  - ui-smoke
created: 2026-12-09
updated: 2026-12-09
---
# M07-064 Keep block hover controls on screen

## Goal

The block grip and add button stay inside the screen whenever they can appear.

## Scope

- The add button and grip reach 52 px left of the editor content (`BLOCK_HOVER_CONTROLS_WIDTH`).
- The page used a 40 px side gutter at `sm` and 48 px at `lg`. Whenever the editor filled the
  available width, the controls sat at the screen or sidebar edge or past it, where the scrolling
  canvas clipped them.
- The page and address-bar containers now use one 64 px gutter from `sm` up. That leaves 12 px of
  clearance at every editor width.
- The maximum container width grew from 820 px to 852 px, so the widest content column stays
  724 px.
- Below `sm` (640 px) the hover grip and add button are not shown. Small screens are touch screens
  without hover, and the 24 px gutter has no room for them.

## Out Of Scope

- Touch-specific block controls.
- Database row checkboxes in the same gutter. They benefit from the wider gutter but keep their
  existing behaviour.

## Owner Layer

editor

## Dependencies

Existing block drag handle plugin and editor page layout.

## Test Coverage

- [x] The page and address-bar gutters, from `sm` up, exceed the controls' reach by at least
  12 px, and no wider breakpoint shrinks them.
- [x] The hover controls follow the `(min-width: 640px)` media query.
- [x] The header keeps the shared container width.

## Implementation Notes

Found during 0.1.20 QA. The plugin checks the media query on each throttled mouse move and before
showing the controls. Selection menus and keyboard actions are unaffected.

## Done When

The scoped behavior works, required coverage passes, and integrated release checks pass.
