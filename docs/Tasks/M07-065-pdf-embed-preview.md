---
status: done
type: feature
milestone: M07
release: "0.1.20"
owner_layer: editor
coverage:
  - unit
  - ui-smoke
created: 2026-12-09
updated: 2026-12-09
---
# M07-065 Inline PDF embed preview

## Goal

PDF embeds show the document inline, without adding a heavy dependency.

## Scope

- The PDF file embed uses the browser's built-in viewer in a lazy, same-origin frame, as set out in
  [Decision 029](../Decisions/029-native-pdf-preview.md).
- A compact one-line header shows a PDF or file icon, the file name, the type and size from a
  `HEAD` request, and an **Open** action.
- A missing file shows "File not found" and disables **Open**. A file that can't be checked shows
  "Couldn't load file" and keeps **Open**.
- No frame is shown for non-PDF files, other origins, or browsers without an inline viewer.
- During presses and drags that start in the app, the frames ignore the pointer.
- `formatAssetSize` moved to `lib/mediaAssets` so the editor can share it without loading the
  Uploads view.

## Out Of Scope

- Rendering thumbnails or page counts.
- Bundling PDF.js.
- Resizing the preview.
- Previews for other file types.

## Owner Layer

editor

## Dependencies

Workspace asset API (`GET`/`HEAD /api/asset`) and the existing `![[file]]` embed syntax.

## Test Coverage

- [x] Frame URL and viewer parameters, including an existing `#page` fragment.
- [x] Page-relative sources and the Markdown round trip.
- [x] Missing, unreachable, non-PDF and remote sources, and browsers without an inline viewer.
- [x] Responses to an old source are ignored once the source changes.
- [x] The pointer-gesture guard is shared by all embeds, is released on destroy, and handles
  nested `dragenter` events.

## Implementation Notes

Found during 0.1.20 QA. Expected browser behaviour, to be confirmed in manual QA:
- Desktop Chrome and Firefox show the full scrollable viewer.
- iOS Safari shows the first page.
- Android Chrome reports no inline viewer and shows the card only.

## Done When

The scoped behavior works, required coverage passes, and integrated release checks pass.
