# Markdown syntax

Rumi uses [GitHub Flavored Markdown (GFM)](https://github.github.com/gfm/) as its primary
Markdown flavor. Standard GFM syntax is the portability baseline for headings, emphasis,
strikethrough, links, images, blockquotes, lists, task lists, tables, code, and thematic breaks.

Rumi keeps Markdown files as the source of truth. Editor-only state, such as the cursor position,
selection, and collapsed headings, is not written to them. Collapsed headings are remembered in the
browser for each page.

Strikethrough uses the GFM double-tilde form: `~~struck through~~`.

## Paragraphs and line breaks

Rumi follows Obsidian's convenient non-strict line-break presentation. A single LF remains part of
the same paragraph and is displayed as a visible line break. A blank line separates paragraphs:

```markdown
first paragraph
second line

new paragraph
```

Rumi writes ordinary multiline paragraphs with a single LF and does not require invisible trailing
spaces. It also reads and preserves explicit Markdown hard breaks written with two trailing spaces,
a trailing backslash, or an HTML `<br>`. Strict CommonMark renderers may display an ordinary single
LF as a space; explicit hard-break syntax remains available when that cross-renderer presentation is
required.

Empty paragraphs are stored as additional blank lines. Blocks are normally separated by one blank
line, so each extra blank line between two blocks is one empty paragraph in the editor:

```markdown
first paragraph


third block after one empty paragraph
```

Leading and trailing blank lines are not kept, and a single blank line between list items does not
create an empty paragraph.

## Rumi extensions

### Highlight

Use double equals signs to highlight inline text:

```markdown
This is ==highlighted text==.
```

The web editor renders the highlighted text as the semantic HTML element
`<mark>highlighted text</mark>` and saves it as `==highlighted text==`.

Highlight syntax is ignored inside inline code, fenced code blocks, and indented code blocks.

### Underline

Use double underscores for underline:

```markdown
This is __underlined text__.
```

Rumi renders this as `<u>underlined text</u>`. This deliberately differs from GFM, where double
underscores represent strong emphasis. Use `**bold text**` for portable bold text.

### Task items

Rumi reads the standard GFM task markers and its compact unchecked form:

```markdown
- [ ] Standard GFM unchecked task
- [] Compact Rumi unchecked task
- [x] Checked task
```

When saving, Rumi writes portable GFM task markers: `- [ ]` for unchecked tasks and `- [x]` for
checked tasks. The compact unchecked form remains readable at every nesting depth for compatibility
with existing Rumi files.

In the web editor, typing `[]`, `[x]`, `- []`, `- [x]`, `-[]`, or `-[x]` at the beginning of a
line creates a task item after the following Space is typed. The standard `- [ ]` form is accepted
too.

### Item icons

A page, database record, folder, database, or the workspace can have an icon in the optional
`icon` frontmatter key of its own file. Folders use their `<Folder>.index.md` companion, databases
use `<Database>.db.md`, and the workspace uses its home page.

```yaml
icon: 🚀                       # one emoji
icon: ph:rocket-launch         # a Phosphor icon (regular weight)
icon: .assets/team-logo.png    # an uploaded image
```

Rumi shows the icon in place of the item's page, folder, or database icon, including in `@`
mentions. Other internal links keep the page, folder, or database icon. `icon` is reserved: it does
not appear in the Properties panel and cannot be used as a database property.

### Mentions

A mention is an internal link whose label starts with `@`, such as `[@Roadmap](Roadmap.md)`. When
the mentioned item is renamed, Rumi updates both the destination and the `@` label. Links with other
labels keep their text.

### Image captions

An image caption is an HTML comment on the line directly above the image, so it stays invisible in
other Markdown viewers:

```markdown
<!-- caption="Front three-quarter view" -->
![](<.assets/image (2).png>)
```

### File and database embeds

Rumi supports an Obsidian-style file embed on its own line:

```markdown
![[.assets/spec-sheet.pdf]]
```

Database views use a fenced `db` block:

````markdown
```db
source: Tasks
view: table
```
````

These blocks remain readable plain text outside Rumi, but their interactive rendering is
Rumi-specific. Mermaid diagrams use ordinary fenced code blocks with the `mermaid` language.

### Two columns

A `columns` fence contains two Markdown sections separated by one standalone `|||` line:

````markdown
```columns
## Left

Text in the first column.

|||

## Right

Text in the second column.
```
````

Both columns can contain headings, lists, code, images and tables. Use a longer outer fence when
nesting code fences; the editor chooses that length automatically. A divider inside a nested code
fence is literal code. A malformed columns fence stays a code block. Ordinary inline pipes such as
`x | y` and GFM tables retain their meaning. Other Markdown viewers display the columns as source.

### Document outline and heading links

The **On this page** menu in the top bar lists the live headings without adding a TOC to source.
Link to a heading with `[Section](#section)` or `[Section](Other.md#section)`. Anchors use lowercase
Unicode text, remove punctuation, replace whitespace with hyphens, and add numeric suffixes for
duplicates. Renaming a heading changes its anchor. Navigation reveals collapsed parent sections.
Markdown table column widths are remembered in the browser per workspace and page, without changing
the table source.

## Read-time compatibility

Workspace link and image destinations containing spaces are accepted without angle brackets and are
saved in portable GFM form, for example `[Notes](<Project notes/index.md>)` and
`![](<.assets/image (2).png>)`. One level of parentheses belongs to the path, so
`![](.assets/image (2).png)` is read as that file, not as an image titled "2". Percent-encoded
destinations such as `![](.assets/image%20(2).png)` name the same file.

Custom inline syntax is not interpreted inside code.

Adjacent images and images beside prose are retained as separate image blocks. An image wrapped in
a Markdown link keeps that destination. Rumi uploads beginning with `.assets/` resolve from the
workspace root; other relative image and file destinations resolve from the current page folder.
