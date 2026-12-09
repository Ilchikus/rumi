---
status: accepted
areas:
  - editor
  - files
  - security
impact: medium
created: 2026-12-09
updated: 2026-12-09
---
# PDF Embeds Preview In The Browser's Own Viewer

## Decision

A PDF file embed (`![[file.pdf]]`) shows a compact header and, below it, the PDF in an `<iframe>`
of the workspace asset URL. The frame uses the browser's built-in viewer: no PDF library ships with
Rumi.

- The frame loads lazily. It opens with `toolbar=0&navpanes=0&view=FitH` after any fragment the
  source already has, such as `#page=4`.
- Before showing anything, the node view sends a `HEAD` request to the asset. The header then shows
  the file's type and size, or "File not found".
- Only a same-origin workspace asset whose served type is `application/pdf` gets a frame. Other
  files, other origins, and browsers that report `navigator.pdfViewerEnabled === false` (for
  example Android Chrome) keep the compact card with **Open**.
- While a press or drag that started in the app is in progress, the root element carries
  `data-rumi-pointer-gesture` and the frames ignore the pointer. This lets block drags, marquee
  selection and files dragged in from the desktop carry on across a preview, instead of the viewer
  capturing them.

The Markdown source does not change.

## Why

PDF.js would add about a megabyte of code and a worker, and every desktop browser already ships a
PDF viewer. A same-origin frame works under the app's existing content security policy
(`default-src 'self'`). API responses carry no framing restrictions, while the app's own pages keep
`frame-ancestors 'none'`.

The viewer runs PDF content in the browser's PDF sandbox, not in Rumi's origin, which is the same
exposure as the existing **Open** action. A sandboxed frame is not an option: Chrome refuses to
render PDFs in one.

Thumbnail rendering, page counts and an in-app viewer are outside this decision.
