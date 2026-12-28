## Next release

- [x] drag near the bottom of viewport should scroll the page, the closer - the faster. i'd say last 10% - 0.5x of scroll speed, last 5% - 1x. what's the baseline of scroll speed decide yourself ([task](Tasks/M07-049-drag-edge-autoscroll.md))
- [x] on cmd+; paste the date. on cmd+shift+; paste date and time. ignore browser grammar default actions for these ([task](Tasks/M07-050-date-time-shortcuts.md))
- [x] when highlighting the text that looks like domain, pass highlighted text to the link input when make link action is triggered. make it selected and active in input, so on keydown or cmd+v it gets replaced completely, otherwise on enter it will apply the highlighted text as url. ([task](Tasks/M07-051-selected-domain-link-input.md))
- [x] https://my.ilchik.com/cars - images broken again ([task](Tasks/M07-052-image-resolution.md))
- [x] a lot of `\` spawned without typing/pasting on my end and source file edits, should be something with the app. [https://qs.ilchik.com/todo](https://qs.ilchik.com/todo) - here. like it's escaping `~`, `_` from what i saw, maybe other chars too. ([task](Tasks/M07-053-minimal-markdown-escaping.md))
- [x] copy text from mermaid sometimes clumsy (triple click is not working properly, clipboard contents is scuffed) ([task](Tasks/M07-054-mermaid-source-copy.md))
- [x] use pele for mermaid instead of mermaid.js itself ([task](Tasks/M07-055-pele-diagrams.md))
- [x] table (block) column resize width is not saved in the ui, just animation to drag-n-drop, on drop width resets. ([task](Tasks/M07-056-table-width-memory.md))
- [x] add columns support: similartly to tables, but only with `|` chars. prob `|` with double space to distinguish with comon `x | y` inline text. perhaps there's a better way, investigate. only 2 cols for now. ([task](Tasks/M07-057-two-column-blocks.md))
- [x] code block:
    - [x] highlight is not working properly (html tested), check highlight algo for all langs presented in current list of supported langs ([task](Tasks/M07-058-code-highlighting.md))
    - [x] can't escape the codeblock on enter, investigate the common practices (notion, obsidian, slack) and implement best ([task](Tasks/M07-059-code-block-exit.md))
- [x] text cursor is not blinking for headings ([task](Tasks/M07-060-heading-caret.md))
- [x] add table of contents (in-source or front end only?) ([task](Tasks/M07-061-document-outline.md))
- [x] on internal link hover, show page preview: title, props, content excerpt ([task](Tasks/M07-062-internal-link-previews.md))
- [x] Support links to page headings via `#heading` anchors ([task](Tasks/M07-063-heading-anchor-links.md))
- [x] internal link hover card has no background ([task](Tasks/M07-062-internal-link-previews.md))
- [x] hover over a heading link: title shows page and heading, excerpt starts at the linked heading ([task](Tasks/M07-062-internal-link-previews.md))
- [x] move table of contents into the top bar: button before the page menu, opens a dropdown ([task](Tasks/M07-061-document-outline.md))
- [x] table of contents: vertical guide lines for nested headings, like lists ([task](Tasks/M07-061-document-outline.md))
- [x] block grip and + button too close to or outside the screen edge on narrow editors; keep the gutter, hide them below sm ([task](Tasks/M07-064-hover-controls-gutter.md))
- [x] PDF embeds look bad: lightweight inline preview ([task](Tasks/M07-065-pdf-embed-preview.md))
- [x] sidebar database props visibility, sort, filter ([task](Tasks/M07-070-sidebar-database-display.md)):
    - [x] selector for property (-ies?) to display as labels next to text
    - [x] sort/filter items in sidebar by prop
    - [x] limit items loading
    - [x] current item in sidebar when touching parent make them static; instead i want the child item become sticky with parent so it's always visible if off-viewport
- [x] move blocks to other file ([task](Tasks/M07-069-move-blocks-to-another-page.md))
    - [x] from block's context actions
    - [x] shortkey
    - [x] drag-n-drop
- [x] drag-n-drop block into db ([task](Tasks/M07-069-move-blocks-to-another-page.md)):
    - [x] into page - append to it
    - [x] between rows - create new item
- [x] `Cmd+F` already works as browser-native feature, let's keep that. But on `Cmd+Shift+F` i want to toggle the find-and-replace modal. good reference is how sublime text working in this regard. It should support regex and normal replacements, buttons to jump between occurences, replace next, replace all. this operation should be stored in the file's operations history to undo on Cmd+Z like any other change. ([task](Tasks/M07-068-find-and-replace.md))
- [x] sometimes highlighted block(s) don't remove on delete keystroke ([task](Tasks/M07-067-delete-highlighted-blocks.md))
- [x] [https://qs.ilchik.com/todo](https://qs.ilchik.com/todo) - double indent checkbox item lost it's block type on reload, i see literal `- []` instead of checkbox ([task](Tasks/M07-066-list-source-safety.md))
- [x] created time and changed time available as properties throughout the app, with sort options ([task](Tasks/M07-071-created-and-changed-time.md))

## Backlog

- [ ] [Confirm the image and escaping fixes against the original private pages](Tasks/xxx-confirm-private-page-reports.md) after signing in. The reported APIs returned 401 during release QA.
- [ ] Slash command on mobile
- [ ] Mobile editor header
- [ ] Mobile zoom-in on focus (editor, login)
- [ ] Block dnd and context actions on mobile
- [ ] [Inline-code caret boundary](Tasks/xxx-inline-code-caret-boundary.md)
- [ ] shortcut to delete text cursor __block__ - currently `cmd+a` then `delete` (should i tho?)

## To think

- Global tags
- Workspace groups: combine nested Rumi workspaces through their parent while keeping each independently served
- Blocks identations and grouping:
    - paragraph, quote, code, heading etc - group under parent block
        - probably just lines starting with `<tab>` in source file are treated as child blocks
        - list items prob should be the child of whole list block but idk it's kinda hard
- 2D and 3D databases:
    - now we have 3D databases - they have props and content
    - 2D databases are like google sheets
        - pivot table could be a special kind of a base
    - alternatively consider another structure for 3D databases - md content can live inside prop. kinda like Notion i think - more structured but less file-first and compatible with Obsidian

## Archive

- [x] [images links failed](Tasks/M07-046-image-paths-with-spaces.md): filenames on load created as `image (23).png`, but at some point insted of images i see only `.png)` - prob some replacement roles took place.
    - [x] regarding images, investigate the possibility to pass the original filename on image paste
- [x] [when dragging parent list item, childs should move with it as a whole](Tasks/M07-047-drag-list-item-with-children.md)
- [x] [preserve heading toggle state](Tasks/M07-048-remember-heading-collapse.md) - investigate if the editor can persist the last state of a heading 1..3 for the user, not conflicting with the file-first approach (no source file edits)
- [x] [update app in settings](Tasks/M07-039-app-update-check-and-install.md) - when current ≠ latest npm, show indicator near `settings` in sidebar. add new item with version and update button if available
- [x] [page/db/folder and workspace icon picker](Tasks/M07-040-workspace-item-icons.md): emojis, phosphor icons and custom uploaded icons
    - [x]  the icon picker opens with noticable delay
- [x] [instead of "authentification required" toast (or similar), show login screen](Tasks/M07-041-session-expiry-login-overlay.md). currently it's blocking edits save (which should remain), but on top of it should be login screen (with redirect to active page if was active at the moment of token expire)
- [x] [any paste action (mouse/shortcut) should not break the sequence for \`\` inline code formatting](Tasks/M07-042-inline-code-input-survives-paste.md)
- [x] [blank lines (or multiple bank lines in a row) are removed on page reload - they should preserve](Tasks/M07-043-preserve-blank-lines.md)
- [x] [offset checkbox icon for list item lower 4px, and the list item - 4 px higher](Tasks/M07-044-list-marker-alignment.md)
- [x] [edits typed right before leaving a page are lost](Tasks/M07-045-save-before-leaving-page.md) (found during QA, also on 0.1.17)
- [x] Initial deep links open the requested route instead of showing a transient not-found state.
- [x] [Breadcrumb context actions](Tasks/M07-036-shared-breadcrumb-context-actions.md) use the same
actions as the sidebar, including Copy URL and Copy relative path.
- [x] [Pinned pages, folders, and databases](Tasks/M07-038-pinned-workspace-items.md) appear above
the main workspace tree and follow rename, move, and deletion changes.
- [x] [Uploads library](Tasks/M07-034-media-library.md) provides one place to browse, preview,
download, copy, rename, and move uploaded files to Trash.
- [x] [Search tabs cycle with Tab and Shift-Tab](Tasks/M07-032-search-tabs-and-recents.md), including
a Recent tab for recently opened workspace documents.
- [x] [Task markers typed before existing content preserve that content](Tasks/M07-033-task-marker-content-preservation.md).
- [x] [Tab and Shift-Tab apply to every eligible item in a multi-line or block selection](Tasks/M07-035-multi-selection-tab-indentation.md).
- [x] Text carrying both link and inline-code formatting uses the inline-code color.
- [x] cmd+block selector to select several areas (like 3+2+4 with non-selected blocks in-between)
- [x] rename change/create block from text to paragraph; add friendly names for block for create/change (e.g. h2, heading 2 will both focus on heading 2)
- [x] add "Create page" for sidebar context menu for folders and databases
- [x] cmd+click/enter on create page (from sidebar or folder/db), also from database view (only cmd+click) should create and open a newly created page with default name highlighted in title rename, so on keydown name changes to whatever input there is
- [x] copy url and relative path: hotkey and wire up ui
- [x] URL paste:
    - [x] Cmd+V on highlighted text - text becomes anchor to url/domain from buffer
    - [x] Cmd+V on text cursor - inline url/domain with buffer contents same for link anchor and url
    - [x] Shift+Cmd+V - replaces highlighted text or pastes buffer as plain text

> for links it's important to understand that buffer contains url: either contains http/https, www., or generic domain format domain.tld, sub.domain.tld, domain.com.tld etc.

- [x] changing lists with identation to other list type resets ident - they need to be preserved
- [x] paragraphs are pasted to google sheets with blank lines in-between, but lists are pasted just fine - fix paragraphs pls
- [x] cmd+click on block handle should toggle block selection state (now it's just toggling on but not off)
- [x] when shift+down on selected block, it adds next block to selection (which is correct). but on shift+up, it should remove selection of a block selected previously, and if only one block left in selection it should add block above (and vice versa).
- [x] inline code
    - [x] cmd+v onto fully highlighted inline code makes it plain text - it should preserve the formatting
- [x] update logo with following image (rumi.md and app)

![](.assets/light.svg)

- [x] \`\`\` does not creates a code block
- [x] open external links in new tab by default, internal - same tab
- [x] add .svg uploads support
- [x] when pasting svg code outside the code block/inline code, i want it to paste as file - prob create a file from code and link to it as other assets. on shift+cmd+v it should paste as text anywhere
- [x] make sure on uploads/assets rename docs have proper links
- [x] sidebar context menu: focus on first item, navigate with arrows, confirm on enter
- [x] after moving current page to trash, navigate to previous page instead of home (check if issue exists, could be for db-pages only)
- [x] cold visit inner url should always open this url regardless of what should be opened on start
- [x] improve link behaviour
    - [x] highlight → remove link makes viewport jump down, it should remain
- [x] dark theme
