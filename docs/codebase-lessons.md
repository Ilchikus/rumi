# Codebase Lessons

These lessons come from the existing Electron implementation and should guide the fresh rebuild.

## Current Strengths To Keep

- Plain Markdown files as user-owned content.
- YAML frontmatter for properties.
- Folder pages via `{folder}.index.md`.
- Databases as folders via `{database}.db.md`.
- Database records as Markdown files.
- Database description/body can be rich content, unlike Notion's limited database description.
- Per-item block interactions for lists, backed by standard nested Markdown list structure.
- ProseMirror as a strong editor foundation.

## Current Pressure Points

The renderer currently coordinates too much:

- File writes.
- SQLite updates.
- Git save hooks.
- Store updates.
- Refreshes.
- Database mutations.
- Rename/delete side effects.

The new server should centralize these as domain commands.

## What Not To Recreate

Do not recreate:

- `window.api` as a one-to-one HTTP API.
- UI components that call raw file operations and then manually update indexes.
- Git/revision flow as a prerequisite for server work.
- Path strings as the only memory of open state without repair mechanisms.
- Markdown serialization on every editor transaction.
- Database domain logic inside React table components.

## Root Cause Pattern

Many existing bugs come from one problem:

```text
The app exposes low-level operations, then asks UI components to coordinate product behavior.
```

The rebuild should invert this:

```text
The runtime exposes product behavior, and UI components express intent.
```

## Good Existing Ideas

Keep:

- File over app.
- Folder-backed databases.
- Rich database page body.
- Sidebar/file-tree mental model.
- Search across pages/folders/databases.
- Assets stored near the workspace.
- Rumi-specific files only where they represent real Rumi objects, like `.db.md` and `.index.md`.

## Database View Investigation

The M06 foundation already parses an array of table views from `.db.md`, supports flat
`filters`/`filterMode` and `sorts`, and evaluates request filters in the runtime. The next database
view slice should extend this path rather than add a second query system.

Current gaps to account for:

- `DatabaseView` always reads `schema.views[0]`; view type and name do not currently select a view.
- The table appends every schema property missing from `view.columns`, so the current UI cannot
  represent a deliberately hidden column even though the YAML has a column list.
- The table sends only local title-search and sort state to `queryDatabase`; saved view filters and
  sorts are not applied by the client.
- Full-page and embedded databases already reuse `DatabaseView`, which is the right seam for shared
  tabs, filters, and visibility controls.
- The embed schema roundtrips `view`, `filter`, and `sort` fields, but only `source` currently
  affects rendering. The `view` field can become the embed's stable selected-view reference; filter
  and sort configuration should remain canonical in `.db.md`.
- Property creation is implemented twice: an inline table form and a separate record/page row with
  a native type selector. A shared anchored menu avoids divergent keyboard and validation behavior.
- Property rename/delete and select-option mutations currently rewrite only flat filters. Nested
  groups require recursive reference repair in the runtime.

## Rumi New Web Client Lessons (0.1.18)

- Every way of leaving the open page must start its pending save first. The autosave timer is
  cancelled when the save state resets or the editor unmounts, so a save started afterwards reads
  stale Markdown. Route new navigation entry points through `saveOpenPageBeforeLeaving`.
- A 401 closes `EventSource` permanently, unlike a network error, so the event stream must be
  resubscribed explicitly after signing in again.
- A loopback client address does not mean "local user": reverse proxies and tunnels connect from
  loopback. Check for proxy headers before granting machine-level actions such as self-update.
- The persisted index is the cheap source for per-node frontmatter, such as tree icons. Any
  single-document `indexPath` call is the choke point for frontmatter changes from saves, record
  edits, and watcher reconciles.
- Numbered-list numbers come from `numberedItemNumbers` for both the saved file and the editor
  display (the numbered list plugin sets each item's CSS counter). Do not reintroduce CSS
  `counter-increment` rules; sibling selectors cannot skip empty paragraphs, so the two drift.

## Rumi New Web Client Lessons (0.1.21)

- Markdown decides how deep a list item can sit, not the editor's `indent`. Write list items through
  `listItemLevels`; four spaces per `indent` turns an orphaned nested item into text or code.
- Content the flat list model cannot hold must be lifted out, never skipped: whatever the parser
  drops is deleted from the file by the next save.
- ProseMirror documents share unchanged nodes between versions. After an awaited request, find blocks
  again by node identity rather than by position; an edited block is a different node.
- The editor has no focus after highlighted blocks are deleted, so `handleKeyDown` never runs there.
  Keys that must still work need a document listener limited to the inactive state.
- Saving a record publishes `page.changed` for its file, not a database change. Views of record
  properties outside the page have to listen for it.
- A file's creation time is not when its page was created: copying or syncing a workspace resets it.
  Use `fileTimes`, which also considers the last change and the first revision.
