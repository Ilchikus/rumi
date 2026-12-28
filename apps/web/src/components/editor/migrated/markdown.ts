// @ts-nocheck -- functionality-first migration from the proven Rumi editor
import { Node as ProseMirrorNode, Schema, Fragment } from "prosemirror-model"
import { unified } from "unified"
import { splitColumnsSource } from "@rumi/markdown"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import { mentionKindForPath } from "./mentionTypes"
import { isExternalLinkHref, normalizeLinkHref } from "./linkHref"
import type {
  Root,
  RootContent,
  Paragraph,
  Heading,
  Text,
  Strong,
  Emphasis,
  Delete,
  InlineCode,
  List,
  ListItem,
  Blockquote,
  Code,
  ThematicBreak,
  Link,
  Image,
  Table,
  TableRow,
  TableCell,
  PhrasingContent as MdastPhrasingContent
} from "mdast"

// Parse markdown string to ProseMirror document
export function parseMarkdown(markdown: string, schema: Schema): ProseMirrorNode {
  // Pre-process custom syntax before remark parsing
  const preprocessed = preprocessCustomSyntax(markdown)

  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .parse(preprocessed) as Root
  removeEmptyItemMarkers(tree)
  demoteImplicitSourceLinks(tree, preprocessed)
  normalizeTaskListItems(tree)

  const blocks = convertBlockSequence(tree.children, schema, preprocessed.split("\n"), false)

  // Ensure at least one paragraph
  if (blocks.length === 0) {
    blocks.push(schema.nodes.paragraph.create())
  }

  return schema.nodes.doc.create(null, blocks)
}

// GFM promotes literal http(s), www, and email patterns to link nodes. Rumi's
// file is authoritative instead: only explicit Markdown source syntax creates
// a durable link. Paste and editor actions therefore serialize a link mark as
// [label](destination), while plain source text remains plain after reload.
function demoteImplicitSourceLinks(node: Root | RootContent, source: string): void {
  if (!("children" in node) || !Array.isArray(node.children)) return

  node.children = node.children.map((child) => {
    if (child.type === "link") {
      const start = child.position?.start.offset
      const end = child.position?.end.offset
      const sourceText = typeof start === "number" && typeof end === "number"
        ? source.slice(start, end)
        : inlineMarkdownText(child.children)
      const firstSourceCharacter = sourceText.trimStart()[0]

      if (firstSourceCharacter !== "[" && firstSourceCharacter !== "<") {
        return {
          type: "text",
          value: sourceText,
          position: child.position
        } as Text
      }
    }

    demoteImplicitSourceLinks(child as RootContent, source)
    return child
  }) as typeof node.children
}

// CommonMark reads an empty item directly below another item's text as something
// else: `- text` then an indented `- ` is a heading underline, which drops the
// text's list item, and `*` or `1.` is more text. The parser sees this private-use
// character as the item's content, and it is removed again from the tree.
const EMPTY_ITEM_CONTENT = "\uE0F1"
const LIST_ITEM_LINE = /^\s*(?:[-+*]|\d{1,9}[.)])(?:\s|$)/u
const EMPTY_LIST_ITEM_LINE = /^\s*(?:[-+*]|\d{1,9}[.)])\s*$/u

function removeEmptyItemMarkers(node: Root | RootContent): void {
  if (!("children" in node) || !Array.isArray(node.children)) return
  node.children = node.children.filter((child) =>
    !(child.type === "text" && child.value === EMPTY_ITEM_CONTENT)
  ) as typeof node.children
  for (const child of node.children) removeEmptyItemMarkers(child as RootContent)
}

// Pre-process custom markdown syntax into HTML that can be parsed
function preprocessCustomSyntax(markdown: string): string {
  const lines = markdown.split("\n")
  let activeFence: { character: "`" | "~"; length: number } | null = null
  // Whether the current unbroken run of lines contains a list item.
  let inListRun = false

  return lines.map((line) => {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/)

    if (activeFence) {
      if (fence && fence[1][0] === activeFence.character && fence[1].length >= activeFence.length) {
        activeFence = null
      }
      return line
    }

    if (fence) {
      activeFence = {
        character: fence[1][0] as "`" | "~",
        length: fence[1].length
      }
      inListRun = false
      return line
    }

    if (!line.trim()) inListRun = false
    else if (inListRun && EMPTY_LIST_ITEM_LINE.test(line)) return `${line.trimEnd()} ${EMPTY_ITEM_CONTENT}`
    else if (LIST_ITEM_LINE.test(line)) inListRun = true

    // Four-space and tab indentation are Markdown code blocks. Nested list
    // markers remain eligible for Rumi inline formatting.
    if (/^(?: {4}|\t)(?![-+*]\s|\d+[.)]\s)/.test(line)) return line

    return preprocessOutsideCodeSpans(line)
  }).join("\n")
}

function normalizeTaskListItems(node: Root | RootContent | ListItem): void {
  if (node.type === "listItem" && typeof node.checked !== "boolean") {
    const paragraph = node.children[0]
    const firstText = paragraph?.type === "paragraph" ? paragraph.children[0] : undefined
    if (firstText?.type === "text") {
      const marker = firstText.value.match(/^\[( |x|X)?\](?=\s|$)/u)
      if (marker) {
        node.checked = marker[1]?.toLowerCase() === "x"
        firstText.value = firstText.value.slice(marker[0].length).replace(/^\s+/u, "")
        if (!firstText.value) paragraph.children.shift()
      }
    }
  }

  if ("children" in node) {
    for (const child of node.children) normalizeTaskListItems(child as RootContent | ListItem)
  }
}

function preprocessOutsideCodeSpans(line: string): string {
  let result = ""
  let plainTextStart = 0
  let cursor = 0

  while (cursor < line.length) {
    if (line[cursor] !== "`") {
      cursor++
      continue
    }

    const openingStart = cursor
    while (cursor < line.length && line[cursor] === "`") cursor++
    const openingLength = cursor - openingStart
    const closingStart = findMatchingBacktickRun(line, cursor, openingLength)

    if (closingStart < 0) {
      cursor = openingStart + openingLength
      continue
    }

    result += preprocessPlainCustomSyntax(line.slice(plainTextStart, openingStart))
    result += line.slice(openingStart, closingStart + openingLength)
    cursor = closingStart + openingLength
    plainTextStart = cursor
  }

  return result + preprocessPlainCustomSyntax(line.slice(plainTextStart))
}

function findMatchingBacktickRun(line: string, from: number, expectedLength: number): number {
  let cursor = from

  while (cursor < line.length) {
    const runStart = line.indexOf("`", cursor)
    if (runStart < 0) return -1

    cursor = runStart
    while (cursor < line.length && line[cursor] === "`") cursor++
    if (cursor - runStart === expectedLength) return runStart
  }

  return -1
}

function preprocessPlainCustomSyntax(markdown: string): string {
  let result = normalizeWorkspaceLinkDestinations(markdown)

  // Underline: __text__ -> <u>text</u> (but not at word boundaries for bold)
  // We need to be careful not to match GFM bold which also uses __
  // Our rule: __ at start of word followed by text and __ at end
  result = result.replace(/(?<!\w)__(?!\s)([^_]+?)__(?!\w)/g, '<u>$1</u>')

  // Highlight default: ==text== -> <mark>text</mark>
  result = result.replace(/==([^=]+)==/g, '<mark>$1</mark>')

  return result
}

// CommonMark requires destinations containing spaces to use angle brackets,
// but workspace paths are frequently authored without them. Accept that
// convenient form on read and let serialization write the portable form.
// One level of parentheses belongs to the path, as in `image (23).png`.
function normalizeWorkspaceLinkDestinations(markdown: string): string {
  return markdown.replace(/(!?\[[^\]\n]*\])\(((?:[^()\n]|\([^()\n]*\))+)\)/gu, (match, label, rawDestination) => {
    const { destination, title } = splitLinkDestinationAndTitle(rawDestination)

    if (
      !/\s/u.test(destination)
      || destination.startsWith("<")
      || /[<>\n\r]/u.test(destination)
    ) {
      return match
    }

    return `${label}(<${destination}>${title})`
  })
}

function splitLinkDestinationAndTitle(value: string): { destination: string; title: string } {
  const trimmed = value.trim()
  const match = trimmed.match(/^(.*?)(\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))$/u)

  return match
    ? { destination: match[1].trim(), title: match[2] }
    : { destination: trimmed, title: "" }
}

interface PositionedBlock {
  node: ProseMirrorNode
  startLine?: number
  endLine?: number
}

// Blocks are normally separated by one blank line, or none between list
// items. Each additional blank line is an empty paragraph, which is how the
// serializer stores them. Only blank lines directly before a block count, so
// skipped source such as comments never turns into empty paragraphs.
function convertBlockSequence(
  children: RootContent[],
  schema: Schema,
  sourceLines: string[],
  quoted: boolean
): ProseMirrorNode[] {
  const positioned: PositionedBlock[] = []
  let caption: { text: string; startLine?: number } | null = null

  for (const [childIndex, child] of children.entries()) {
    if (child.type === "list") {
      positioned.push(...convertListPositioned(child, schema, 0, sourceLines))
      continue
    }

    const captionText = imageCaptionFor(child, children[childIndex + 1])
    if (captionText !== null) {
      caption = { text: captionText, startLine: child.position?.start.line }
      continue
    }

    const block = convertBlock(child, schema, sourceLines)
    const blockCaption = caption
    caption = null
    if (!block) continue
    const nodes = Array.isArray(block) ? block : [block]
    nodes.forEach((node, index) => positioned.push({
      node: index === 0 && blockCaption && node.type.name === "image"
        ? node.type.create({ ...node.attrs, caption: blockCaption.text })
        : node,
      startLine: index === 0 ? blockCaption?.startLine ?? child.position?.start.line : undefined,
      endLine: index === nodes.length - 1 ? child.position?.end.line : undefined
    }))
  }

  const blocks: ProseMirrorNode[] = []
  let previous: PositionedBlock | null = null

  for (const block of positioned) {
    if (previous?.endLine && block.startLine) {
      const blankLines = countBlankLinesBefore(sourceLines, block.startLine, previous.endLine, quoted)
      for (let extra = 1; extra < blankLines; extra++) {
        blocks.push(schema.nodes.paragraph.create())
      }
    }
    blocks.push(block.node)
    previous = block
  }

  return blocks
}

// The serializer stores an image caption as a comment on the line directly
// above the image: `<!-- caption="..." -->`.
function imageCaptionFor(node: RootContent, next: RootContent | undefined): string | null {
  if (node.type !== "html" || next?.type !== "paragraph") return null
  const match = node.value.trim().match(/^<!--\s*caption="([^"]*)"\s*-->$/u)
  if (!match) return null
  const only = next.children.length === 1 ? next.children[0] : null
  const isImage = only?.type === "image"
    || (only?.type === "link" && only.children.length === 1 && only.children[0].type === "image")
  if (!isImage) return null
  const commentEnd = node.position?.end.line
  const imageStart = next.position?.start.line
  if (commentEnd !== undefined && imageStart !== undefined && imageStart !== commentEnd + 1) return null
  return match[1].replace(/&quot;/gu, '"')
}

function countBlankLinesBefore(
  sourceLines: string[],
  startLine: number,
  afterLine: number,
  quoted: boolean
): number {
  const blank = quoted ? /^[\s>]*$/u : /^\s*$/u
  let count = 0

  for (let line = startLine - 1; line > afterLine; line--) {
    if (!blank.test(sourceLines[line - 1] ?? "")) break
    count++
  }

  return count
}

function convertBlock(
  node: RootContent,
  schema: Schema,
  sourceLines: string[] = []
): ProseMirrorNode | ProseMirrorNode[] | null {
  switch (node.type) {
    case "paragraph":
      return convertParagraph(node, schema)
    case "heading":
      return convertHeading(node, schema)
    case "list":
      return convertListPositioned(node, schema, 0, sourceLines).map((block) => block.node)
    case "blockquote":
      return convertBlockquote(node, schema, sourceLines)
    case "code":
      return convertCodeBlock(node, schema)
    case "table":
      return convertTable(node as Table, schema)
    case "thematicBreak":
      return schema.nodes.horizontal_rule?.create() || null
    case "html":
      // Handle HTML blocks (like our preprocessed custom syntax)
      return convertHtmlBlock(node.value, schema)
    default:
      // For unsupported block types, try to convert to paragraph
      if ("children" in node && Array.isArray(node.children)) {
        const inline = convertInlineContent(node.children as MdastPhrasingContent[], schema)
        return schema.nodes.paragraph.create(null, inline)
      }
      return null
  }
}

function convertHtmlBlock(html: string, schema: Schema): ProseMirrorNode | null {
  // Simple HTML block handling - convert to paragraph with inline content
  const inline = parseInlineHtml(html, schema)
  if (inline.length > 0) {
    return schema.nodes.paragraph.create(null, inline)
  }
  return null
}

const OBSIDIAN_EMBED_REGEX = /^!\[\[([^[\]]+)\]\]$/

function convertParagraph(node: Paragraph, schema: Schema): ProseMirrorNode | ProseMirrorNode[] {
  if (node.children.length === 1 && node.children[0].type === "text" && schema.nodes.file_embed) {
    const text = (node.children[0] as Text).value.trim()
    const match = text.match(OBSIDIAN_EMBED_REGEX)
    if (match) {
      return schema.nodes.file_embed.create({ src: match[1].trim() })
    }
  }

  if (schema.nodes.image && node.children.some((child) => child.type === "image" || (child.type === "link" && child.children.some((nested) => nested.type === "image")))) {
    const blocks: ProseMirrorNode[] = []
    let text: MdastPhrasingContent[] = []
    // Spaces and line breaks at the edges of a text run only separate it from
    // the neighbouring images; a run made of nothing else is not a paragraph.
    const isSeparator = (child: MdastPhrasingContent) =>
      child.type === "break" || (child.type === "text" && !child.value.trim())
    const flush = () => {
      while (text.length && isSeparator(text[0])) text.shift()
      while (text.length && isSeparator(text[text.length - 1])) text.pop()
      if (text[0]?.type === "text") text[0] = { ...text[0], value: text[0].value.trimStart() }
      const last = text.length - 1
      if (text[last]?.type === "text") text[last] = { ...text[last], value: text[last].value.trimEnd() }
      if (text.length) blocks.push(schema.nodes.paragraph.create(null, convertInlineContent(text, schema)))
      text = []
    }
    for (const child of node.children) {
      const image = child.type === "image" ? child : child.type === "link" && child.children.length === 1 && child.children[0].type === "image" ? child.children[0] : null
      if (image) {
        flush()
        blocks.push(schema.nodes.image.create({ src: image.url, alt: image.alt || "", title: image.title || null, href: child.type === "link" ? child.url : null }))
      } else text.push(child)
    }
    flush()
    return blocks
  }

  const inline = convertInlineContent(node.children, schema)
  return schema.nodes.paragraph.create(null, inline)
}

function convertHeading(node: Heading, schema: Schema): ProseMirrorNode {
  const level = Math.min(node.depth, 3) // Cap at h3
  const inline = convertInlineContent(node.children, schema)
  return schema.nodes.heading.create({ level }, inline)
}

// Convert list to flat blocks (bullet_item, numbered_item, or task_item)
function convertListPositioned(
  node: List,
  schema: Schema,
  indent: number,
  sourceLines: string[]
): PositionedBlock[] {
  const isTaskList = node.children.some(item => typeof item.checked === "boolean")
  const blocks: PositionedBlock[] = []

  for (const item of node.children) {
    const itemBlocks = convertListItemFlat(item, schema, node.ordered, isTaskList, indent, sourceLines)
    blocks.push(...itemBlocks)
  }

  return blocks
}

// Convert a single list item to flat blocks
function convertListItemFlat(
  node: ListItem,
  schema: Schema,
  isOrdered: boolean,
  isTask: boolean,
  indent: number,
  sourceLines: string[]
): PositionedBlock[] {
  const blocks: PositionedBlock[] = []
  const startLine = node.position?.start.line

  // Determine the node type
  let nodeType: typeof schema.nodes[string] | undefined
  const attrs: Record<string, unknown> = { indent }

  if (isTask && typeof node.checked === "boolean") {
    nodeType = schema.nodes.task_item
    attrs.checked = node.checked
  } else if (isOrdered) {
    nodeType = schema.nodes.numbered_item
  } else {
    nodeType = schema.nodes.bullet_item
  }

  if (!nodeType) return blocks

  // The first paragraph or heading becomes the item content and nested lists
  // become deeper items. The flat model cannot nest anything else in an item, so
  // those blocks follow it at the top level instead of being dropped.
  let contentProcessed = false

  for (const child of node.children) {
    if ((child.type === "paragraph" || child.type === "heading") && !contentProcessed && blocks.length === 0) {
      blocks.push({
        node: nodeType.create(attrs, convertInlineContent(child.children, schema)),
        startLine,
        endLine: child.position?.end.line
      })
      contentProcessed = true
      continue
    }

    if (!contentProcessed) {
      blocks.push({ node: nodeType.create(attrs), startLine, endLine: startLine })
      contentProcessed = true
    }

    if (child.type === "list") {
      blocks.push(...convertListPositioned(child as List, schema, indent + 1, sourceLines))
      continue
    }

    const converted = convertBlock(child as RootContent, schema, sourceLines)
    if (!converted) continue
    const nodes = Array.isArray(converted) ? converted : [converted]
    nodes.forEach((block, index) => blocks.push({
      node: block,
      startLine: index === 0 ? child.position?.start.line : undefined,
      endLine: index === nodes.length - 1 ? child.position?.end.line : undefined
    }))
  }

  if (!contentProcessed) {
    blocks.push({ node: nodeType.create(attrs), startLine, endLine: startLine })
  }

  return blocks
}

function convertBlockquote(
  node: Blockquote,
  schema: Schema,
  sourceLines: string[]
): ProseMirrorNode | null {
  if (!schema.nodes.blockquote) return null

  const content = convertBlockSequence(node.children as RootContent[], schema, sourceLines, true)
  return schema.nodes.blockquote.create(null, content)
}

function convertTable(node: Table, schema: Schema): ProseMirrorNode | null {
  if (!schema.nodes.table || !schema.nodes.table_row || !schema.nodes.table_cell || !schema.nodes.table_header) return null

  const rows: ProseMirrorNode[] = []
  node.children.forEach((row, rowIndex) => {
    const cells: ProseMirrorNode[] = []
    row.children.forEach((cell, columnIndex) => {
      const cellContent = convertInlineContent(cell.children, schema)
      const cellType = rowIndex === 0 ? schema.nodes.table_header : schema.nodes.table_cell
      cells.push(cellType.create(
        { alignment: node.align?.[columnIndex] ?? null },
        cellContent.length > 0 ? cellContent : null
      ))
    })
    rows.push(schema.nodes.table_row.create(null, cells))
  })

  return schema.nodes.table.create(null, rows)
}

function convertCodeBlock(node: Code, schema: Schema): ProseMirrorNode | null {
  if (node.lang === "columns" && schema.nodes.columns) {
    const sections = splitColumnsSource(node.value || "")
    if (sections) {
      const columns = sections.map((source) => schema.nodes.column.create(null, parseMarkdown(source, schema).content))
      return schema.nodes.columns.create(null, columns)
    }
    // Malformed containers remain ordinary source, never silently drop content.
  }

  // Check if it's a mermaid diagram
  if (node.lang === "mermaid" && schema.nodes.mermaid) {
    const code = node.value || ""
    return schema.nodes.mermaid.create(
      { mode: "view" },
      code ? schema.text(code) : null
    )
  }

  // Check if it's a database embed
  if (node.lang === "db" && schema.nodes.database_embed) {
    const attrs: Record<string, string> = { source: "", viewType: "", filter: "", sort: "" }
    const lines = (node.value || "").split("\n")
    for (const line of lines) {
      const match = line.match(/^(\w+):\s*(.*)$/)
      if (match) {
        const [, key, value] = match
        if (key === "source") attrs.source = value.trim()
        else if (key === "view") attrs.viewType = value.trim()
        else if (key === "filter") attrs.filter = value.trim()
        else if (key === "sort") attrs.sort = value.trim()
      }
    }
    return schema.nodes.database_embed.create(attrs)
  }

  if (!schema.nodes.code_block) return null
  return schema.nodes.code_block.create(
    { language: node.lang || null },
    node.value ? schema.text(node.value) : null
  )
}

function convertInlineContent(
  children: MdastPhrasingContent[],
  schema: Schema,
  inheritedMarks: Array<{ name: MarkName; attrs?: MarkAttrs }> = []
): ProseMirrorNode[] {
  const result: ProseMirrorNode[] = []
  let activeMarks = [...inheritedMarks]

  for (const child of children) {
    if (child.type === "html") {
      const customMarkTag = parseCustomMarkTag(child.value)
      if (customMarkTag) {
        if (customMarkTag.closing) {
          const markIndex = activeMarks.map((mark) => mark.name).lastIndexOf(customMarkTag.mark.name)
          if (markIndex >= 0) activeMarks.splice(markIndex, 1)
        } else {
          activeMarks.push(customMarkTag.mark)
        }
        continue
      }
    }

    const inlineNode = child.type === "text"
      && result.at(-1)?.type.name === "hard_break"
      && child.value.startsWith("\n")
      ? { ...child, value: child.value.slice(1) }
      : child
    const nodes = convertInline(inlineNode, schema, activeMarks)
    result.push(...nodes)
  }

  return result
}

type MarkName = "bold" | "italic" | "underline" | "strikethrough" | "code" | "link" | "highlight"
type MarkAttrs = {
  href?: string
  title?: string | null
  mention?: boolean
  mentionKind?: "folder" | "database" | "page" | null
}

function parseCustomMarkTag(html: string): {
  closing: boolean
  mark: { name: MarkName; attrs?: MarkAttrs }
} | null {
  const tag = html.trim()

  if (/^<u>$/i.test(tag)) return { closing: false, mark: { name: "underline" } }
  if (/^<\/u>$/i.test(tag)) return { closing: true, mark: { name: "underline" } }
  if (/^<\/mark>$/i.test(tag)) return { closing: true, mark: { name: "highlight" } }

  if (/^<mark>$/i.test(tag)) return { closing: false, mark: { name: "highlight" } }

  return null
}

function convertInline(node: MdastPhrasingContent, schema: Schema, marks: Array<{ name: MarkName; attrs?: MarkAttrs }>): ProseMirrorNode[] {
  switch (node.type) {
    case "text":
      return createTextAndSoftBreaks(node.value, marks, schema)

    case "strong":
      return convertInlineContent(node.children, schema, [...marks, { name: "bold" }])

    case "emphasis":
      return convertInlineContent(node.children, schema, [...marks, { name: "italic" }])

    case "delete":
      return convertInlineContent(node.children, schema, [...marks, { name: "strikethrough" }])

    case "inlineCode":
      return [createTextWithMarks(node.value, [...marks, { name: "code" }], schema)]

    case "link": {
      const mention = inlineMarkdownText(node.children).startsWith("@")
      const converted = convertInlineContent(node.children, schema, [
        ...marks,
        {
          name: "link",
          attrs: {
            href: node.url,
            title: node.title,
            mention,
            mentionKind: mention ? mentionKindForPath(node.url) : null
          }
        }
      ])
      const linkContent = mention ? withoutMentionPrefix(converted, schema) : converted
      if (schema.nodes.link_marker) {
        const external = isExternalLinkHref(node.url)
        return [
          schema.nodes.link_marker.create({
            href: external ? normalizeLinkHref(node.url) : node.url,
            linkType: external ? "external" : "internal",
            mentionKind: mentionKindForPath(node.url),
            mention: mention && !external
          }),
          ...linkContent
        ]
      }
      return linkContent
    }

    case "html":
      // Handle inline HTML (our custom syntax)
      return parseInlineHtml(node.value, schema, marks)

    case "break":
      return [schema.nodes.hard_break.create()]

    default:
      // For other inline types, try to get text content
      if ("value" in node && typeof node.value === "string") {
        return createTextAndSoftBreaks(node.value, marks, schema)
      }
      if ("children" in node && Array.isArray(node.children)) {
        return flatMap(node.children as MdastPhrasingContent[], (child) =>
          convertInline(child, schema, marks)
        )
      }
      return []
  }
}

function inlineMarkdownText(nodes: MdastPhrasingContent[]): string {
  return nodes.map((node) => {
    if ("value" in node && typeof node.value === "string") return node.value
    if ("children" in node && Array.isArray(node.children)) {
      return inlineMarkdownText(node.children as MdastPhrasingContent[])
    }
    return ""
  }).join("")
}

function withoutMentionPrefix(nodes: ProseMirrorNode[], schema: Schema): ProseMirrorNode[] {
  let removed = false
  return nodes.flatMap((node) => {
    if (removed || !node.isText || !node.text?.startsWith("@")) return [node]
    removed = true
    const text = node.text.slice(1)
    return text ? [schema.text(text, node.marks)] : []
  })
}

function parseInlineHtml(html: string, schema: Schema, existingMarks: Array<{ name: MarkName; attrs?: MarkAttrs }> = []): ProseMirrorNode[] {
  const results: ProseMirrorNode[] = []

  if (/^<br\s*\/?>$/i.test(html.trim()) && schema.nodes.hard_break) {
    return [schema.nodes.hard_break.create()]
  }

  // Parse <u>text</u>
  const underlineMatch = html.match(/<u>([^<]+)<\/u>/)
  if (underlineMatch) {
    results.push(createTextWithMarks(underlineMatch[1], [...existingMarks, { name: "underline" }], schema))
    return results
  }

  // Parse <mark>text</mark>
  const markMatch = html.match(/<mark>([^<]+)<\/mark>/)
  if (markMatch) {
    results.push(createTextWithMarks(markMatch[1], [...existingMarks, { name: "highlight" }], schema))
    return results
  }

  // If no match, return as plain text
  const textContent = html.replace(/<[^>]+>/g, '')
  if (textContent) {
    results.push(createTextWithMarks(textContent, existingMarks, schema))
  }

  return results
}

function createTextAndSoftBreaks(
  text: string,
  marks: Array<{ name: MarkName; attrs?: MarkAttrs }>,
  schema: Schema
): ProseMirrorNode[] {
  const parts = text.split("\n")
  const nodes: ProseMirrorNode[] = []

  parts.forEach((part, index) => {
    if (part) nodes.push(createTextWithMarks(part, marks, schema))
    if (index < parts.length - 1 && schema.nodes.soft_break) {
      nodes.push(schema.nodes.soft_break.create())
    }
  })

  return nodes
}

function createTextWithMarks(text: string, marks: Array<{ name: MarkName; attrs?: MarkAttrs }>, schema: Schema): ProseMirrorNode {
  if (!text) return schema.text(" ")

  const pmMarks = marks
    .filter((m) => schema.marks[m.name])
    .map((m) => schema.marks[m.name].create(m.attrs || {}))

  return schema.text(text, pmMarks)
}

function flatMap<T, U>(arr: T[], fn: (item: T) => U[]): U[] {
  return arr.reduce<U[]>((acc, item) => acc.concat(fn(item)), [])
}

// Serialize ProseMirror document to markdown string
export function serializeMarkdown(doc: ProseMirrorNode): string {
  const lines: string[] = []
  serializeBlocks(doc, lines, "")
  // Remove trailing empty lines but keep one newline at end
  let result = lines.join("\n")
  result = result.replace(/\n+$/, "\n")
  return result
}

const LIST_ITEM_TYPES = new Set(["bullet_item", "numbered_item", "task_item"])

/**
 * The nesting level each list item among `parent`'s children is saved at, by
 * child index. Markdown can only nest an item one level below the item it
 * belongs to, but an item can sit deeper than that after its parent was deleted
 * or moved. Such an item takes the deepest level its list allows, instead of
 * being written with an indent that Markdown reads as text or code.
 */
export function listItemLevels(parent: ProseMirrorNode): Map<number, number> {
  const levels = new Map<number, number>()
  let openIndents: number[] = []
  parent.forEach((node, _offset, index) => {
    if (isEmptyParagraph(node)) return
    if (!LIST_ITEM_TYPES.has(node.type.name)) {
      openIndents = []
      return
    }
    const indent: number = node.attrs.indent || 0
    while (openIndents.length > 0 && openIndents[openIndents.length - 1] >= indent) openIndents.pop()
    levels.set(index, openIndents.length)
    openIndents.push(indent)
  })
  return levels
}

/**
 * The number of each numbered item among `parent`'s children, by child index.
 * The file and the editor both number lists with this, so they always agree.
 * An empty paragraph does not end a list, matching Markdown where blank lines
 * between items keep one list; any other block does. Each indent level counts
 * on from its last item, and returning to a level restarts every deeper one.
 */
export function numberedItemNumbers(parent: ProseMirrorNode): Map<number, number> {
  const numbers = new Map<number, number>()
  const levels = listItemLevels(parent)
  let counters: number[] = []
  parent.forEach((node, _offset, index) => {
    if (isEmptyParagraph(node)) return
    if (node.type.name !== "numbered_item") {
      counters = []
      return
    }
    const level = levels.get(index) ?? 0
    counters = counters.slice(0, level + 1)
    counters[level] = (counters[level] ?? 0) + 1
    numbers.set(index, counters[level])
  })
  return numbers
}

function serializeBlocks(parent: ProseMirrorNode, lines: string[], indent: string): void {
  const numbers = numberedItemNumbers(parent)
  const levels = listItemLevels(parent)
  // Marker widths of the items the current one is nested in, outermost first.
  let markerWidths: number[] = []
  let prevNodeType: string | null = null

  let firstContentIndex = -1
  let lastContentIndex = -1
  parent.forEach((node, _, index) => {
    if (isEmptyParagraph(node)) return
    if (firstContentIndex < 0) firstContentIndex = index
    lastContentIndex = index
  })

  parent.forEach((node, _, index) => {
    const typeName = node.type.name
    const isListItem = LIST_ITEM_TYPES.has(typeName)
    const wasListItem = prevNodeType !== null && LIST_ITEM_TYPES.has(prevNodeType)

    // An empty paragraph between blocks is one blank line beyond the normal
    // separator. Leading and trailing empty paragraphs are not stored.
    if (isEmptyParagraph(node)) {
      if (index > firstContentIndex && index < lastContentIndex) {
        if (wasListItem) lines.push("")
        lines.push("")
        prevNodeType = typeName
      }
      return
    }

    // Add empty line when transitioning from list items to non-list or at end of doc
    if (wasListItem && !isListItem) {
      lines.push("")
    }

    const listNumber = numbers.get(index)
    let itemIndent = indent
    if (isListItem) {
      markerWidths = markerWidths.slice(0, levels.get(index) ?? 0)
      itemIndent += " ".repeat(markerWidths.reduce((total, width) => total + width, 0))
      // Four columns per level, or more below numbers such as `100.`, whose
      // content starts further right.
      markerWidths.push(typeName === "numbered_item" ? Math.max(4, `${listNumber}. `.length) : 4)
    }
    serializeBlock(node, lines, itemIndent, listNumber)
    prevNodeType = typeName

    // End a final list with a blank line; trailing empty paragraphs are not stored.
    if (isListItem && index === lastContentIndex) {
      lines.push("")
    }
  })
}

function isEmptyParagraph(node: ProseMirrorNode): boolean {
  return node.type.name === "paragraph" && node.content.size === 0
}

function serializeBlock(node: ProseMirrorNode, lines: string[], indent: string, listNumber = 1): void {
  switch (node.type.name) {
    case "paragraph":
      lines.push(indent + serializeInline(node))
      lines.push("")
      break

    case "heading":
      const hashes = "#".repeat(node.attrs.level)
      lines.push(indent + hashes + " " + serializeInline(node))
      lines.push("")
      break

    // For list items `indent` already includes their nesting level.
    case "bullet_item":
      lines.push(indent + "- " + serializeInline(node))
      break

    case "numbered_item":
      lines.push(indent + `${listNumber}. ` + serializeInline(node))
      break

    case "task_item": {
      const checkbox = node.attrs.checked ? "[x]" : "[ ]"
      const content = serializeInline(node)
      lines.push(indent + `- ${checkbox}` + (content ? ` ${content}` : ""))
      break
    }

    case "blockquote":
      const quoteLines: string[] = []
      serializeBlocks(node, quoteLines, "")
      // End the quote with a plain blank line like every other block, so a
      // following empty paragraph adds exactly one more blank line.
      while (quoteLines.length > 0 && quoteLines[quoteLines.length - 1] === "") quoteLines.pop()
      quoteLines.forEach((line) => {
        lines.push(indent + "> " + line)
      })
      lines.push("")
      break

    case "columns": {
      const columns: string[] = []
      node.forEach((column) => columns.push(serializeMarkdown(columnDocument(column)).trimEnd()))
      const source = columns.join("\n\n|||\n\n")
      const fence = codeFenceFor(source)
      lines.push(indent + fence + "columns")
      source.split("\n").forEach((line) => lines.push(indent + line))
      lines.push(indent + fence, "")
      break
    }

    case "code_block": {
      const fence = codeFenceFor(node.textContent)
      lines.push(indent + fence + (node.attrs.language || ""))
      node.textContent.split("\n").forEach((line) => lines.push(indent + line))
      lines.push(indent + fence, "")
      break
    }

    case "mermaid": {
      const fence = codeFenceFor(node.textContent)
      lines.push(indent + fence + "mermaid")
      const code = node.textContent
      code.split("\n").forEach((line: string) => {
        lines.push(indent + line)
      })
      lines.push(indent + fence, "")
      break
    }

    case "database_embed":
      lines.push(indent + "```db")
      if (node.attrs.source) lines.push(indent + "source: " + node.attrs.source)
      if (node.attrs.viewType) lines.push(indent + "view: " + node.attrs.viewType)
      if (node.attrs.filter) lines.push(indent + "filter: " + node.attrs.filter)
      if (node.attrs.sort) lines.push(indent + "sort: " + node.attrs.sort)
      lines.push(indent + "```")
      lines.push("")
      break

    case "file_embed":
      lines.push(indent + `![[${node.attrs.src || ""}]]`)
      lines.push("")
      break

    case "table":
      serializeTable(node, lines, indent)
      break

    case "image":
      const alt = node.attrs.alt || ""
      const src = node.attrs.src || ""
      const title = node.attrs.title ? ` "${node.attrs.title}"` : ""
      // Presentation (alignment and width) lives in .rumi/presentation.json.
      if (node.attrs.caption) {
        lines.push(indent + `<!-- caption="${node.attrs.caption.replace(/"/g, '&quot;')}" -->`)
      }
      const image = `![${alt}](${serializeLinkDestination(src)}${title})`
      lines.push(indent + (node.attrs.href ? `[${image}](${serializeLinkDestination(node.attrs.href)})` : image))
      lines.push("")
      break

    case "horizontal_rule":
      lines.push(indent + "---")
      lines.push("")
      break

    default:
      // Fallback: serialize as paragraph
      lines.push(indent + serializeInline(node))
      lines.push("")
  }
}

function codeFenceFor(source: string): string {
  const longest = Math.max(2, ...(source.match(/`+/g) ?? []).map((run) => run.length))
  return "`".repeat(longest + 1)
}

function columnDocument(column: ProseMirrorNode): ProseMirrorNode {
  return column.type.schema.nodes.doc.create(null, column.content)
}

function serializeTable(node: ProseMirrorNode, lines: string[], indent: string): void {
  const rows: string[][] = []
  const alignments: Array<string | null> = []
  node.forEach((row) => {
    const cells: string[] = []
    row.forEach((cell, _, columnIndex) => {
      cells.push(serializeInline(cell))
      if (rows.length === 0) alignments[columnIndex] = cell.attrs.alignment || null
    })
    rows.push(cells)
  })

  if (rows.length === 0) return

  // Compute column widths
  const colCount = Math.max(...rows.map(r => r.length))
  const widths: number[] = Array(colCount).fill(3)
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      widths[i] = Math.max(widths[i], row[i].length)
    }
  }

  // Header row
  const header = rows[0]
  lines.push(indent + "| " + widths.map((w, i) => (header[i] || "").padEnd(w)).join(" | ") + " |")
  // Separator
  lines.push(indent + "| " + widths.map((_, index) => tableAlignmentDelimiter(alignments[index])).join(" | ") + " |")
  // Data rows
  for (let r = 1; r < rows.length; r++) {
    lines.push(indent + "| " + widths.map((w, i) => (rows[r][i] || "").padEnd(w)).join(" | ") + " |")
  }
  lines.push("")
}

function tableAlignmentDelimiter(alignment: string | null | undefined): string {
  switch (alignment) {
    case "left":
      return ":---"
    case "center":
      return ":---:"
    case "right":
      return "---:"
    default:
      return "---"
  }
}

function serializeListItem(node: ProseMirrorNode, lines: string[], indent: string, bullet: string): void {
  let first = true
  node.forEach((child) => {
    if (first) {
      // First child gets the bullet
      if (child.type.name === "paragraph") {
        lines.push(indent + bullet + serializeInline(child))
      } else {
        const subLines: string[] = []
        serializeBlock(child, subLines, "")
        if (subLines.length > 0) {
          lines.push(indent + bullet + subLines[0])
          for (let i = 1; i < subLines.length; i++) {
            lines.push(indent + "  " + subLines[i])
          }
        }
      }
      first = false
    } else {
      // Subsequent children are indented
      serializeBlock(child, lines, indent + "  ")
    }
  })
}

const readableInlineCache = new Map<string, string>()
function serializeInline(parent: ProseMirrorNode): string {
  let conservative = ""
  let readable = ""
  parent.forEach((node) => {
    if (node.isText) {
      const code = node.marks.some((mark) => mark.type.name === "code")
      const escaped = code ? node.text || "" : escapeMarkdownText(node.text || "", conservative.length === 0 || conservative.endsWith("\n"))
      const candidate = code ? escaped : escaped.replace(/\\([_~])/g, "$1")
      conservative += serializeMarkedText(node, escaped)
      readable += serializeMarkedText(node, candidate)
    } else if (node.type.name === "soft_break" || node.type.name === "hard_break") {
      const newline = node.type.name === "hard_break" ? "  \n" : "\n"
      conservative += newline
      readable += newline
    }
    // Link marker atoms are derived chrome; the adjacent mark owns source.
  })
  if (readable === conservative) return conservative
  // Single delimiters and ASCII intraword underscores cannot introduce markup.
  // Keep ordinary prose on a cheap path; validate potential delimiter pairs below.
  const underscores = readable.match(/_/g)?.length ?? 0
  const tildes = readable.match(/~/g)?.length ?? 0
  if (tildes < 2 && (underscores < 2 || !/(?<![a-zA-Z0-9])_|_(?![a-zA-Z0-9])/u.test(readable))) return readable
  const key = conservative + "\0" + JSON.stringify(parent.content.toJSON())
  const cached = readableInlineCache.get(key)
  if (cached !== undefined) return cached
  // Validate the whole inline sequence, including mark boundaries. Individually
  // harmless delimiters can pair up across bold text or links after serialization.
  const reparsed = parseMarkdown(readable, parent.type.schema)
  const unchanged = reparsed.childCount === 1 && reparsed.firstChild?.type.name === "paragraph"
    && reparsed.firstChild.content.eq(parent.content)
  const result = unchanged ? readable : conservative
  if (readableInlineCache.size >= 500) readableInlineCache.delete(readableInlineCache.keys().next().value!)
  readableInlineCache.set(key, result)
  return result
}

function serializeMarkedText(node: ProseMirrorNode, source: string): string {
  let text = source
  for (const mark of node.marks) {
    switch (mark.type.name) {
      case "bold": text = `**${text}**`; break
      case "italic": text = `*${text}*`; break
      case "underline": text = `__${text}__`; break
      case "strikethrough": text = `~~${text}~~`; break
      case "code": text = `\`${text}\``; break
      case "highlight": text = `==${text}==`; break
      case "link": {
        const title = mark.attrs.title ? ` "${mark.attrs.title}"` : ""
        const label = mark.attrs.mention ? `@${text}` : text
        text = `[${label}](${serializeLinkDestination(mark.attrs.href)}${title})`
        break
      }
    }
  }
  return text
}

function escapeMarkdownText(text: string, startsAtLineStart: boolean): string {
  return text.split("\n").map((sourceLine, index) => {
    const atLineStart = index > 0 || startsAtLineStart
    let line = sourceLine.replace(/\\/g, "\\\\")

    if (atLineStart) {
      const leadingWhitespace = line.match(/^[\t ]+/u)?.[0] ?? ""
      if (leadingWhitespace) {
        const encodedWhitespace = leadingWhitespace
          .replace(/\t/g, "&#9;")
          .replace(/ /g, "&#32;")
        line = encodedWhitespace + line.slice(leadingWhitespace.length)
      } else {
        line = line
          .replace(/^(#{1,6})(?=[\t ]|$)/u, "\\$1")
          .replace(/^([>+-])(?=[\t ]|$)/u, "\\$1")
          .replace(/^(\d+)([.)])(?=[\t ]|$)/u, "$1\\$2")
          .replace(/^(-{3,}|_{3,})(?=[\t ]*$)/u, "\\$1")
      }
    }

    return line
      .replace(/\*/g, "\\*")
      .replace(/_/g, "\\_")
      .replace(/~/g, "\\~")
      .replace(/`/g, "\\`")
      .replace(/\[/g, "\\[")
      .replace(/</g, "\\<")
      .replace(/\|/g, "\\|")
      .replace(/==/g, "\\=\\=")
  }).join("\n")
}

function serializeLinkDestination(href: string): string {
  return /\s/u.test(href) && !href.startsWith("<")
    ? `<${href}>`
    : href
}
