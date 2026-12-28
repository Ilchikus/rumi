import type { Node as ProseMirrorNode } from "prosemirror-model"
import { closeHistory } from "prosemirror-history"
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import { collapsibleHeadingsKey, findSectionEnd } from "./collapsibleHeadings"

export interface FindQuery {
  search: string
  caseSensitive: boolean
  wholeWord: boolean
  regexp: boolean
}

export interface FindMatch {
  from: number
  to: number
  /** The regular-expression result, used to expand `$1` in a replacement. */
  result: RegExpExecArray
}

export interface FindReplaceState {
  query: FindQuery | null
  matches: readonly FindMatch[]
  /** Index of the current match, or -1 without matches. */
  active: number
  /** The search is not a valid regular expression. */
  invalid: boolean
  decorations: DecorationSet
}

type FindReplaceMeta =
  | { type: "query"; query: FindQuery | null }
  | { type: "activate"; index: number }

export const findReplaceKey = new PluginKey<FindReplaceState>("findReplace")

// Highlighting is a visual aid; navigation and replacement cover every match.
const MAX_HIGHLIGHTED_MATCHES = 2000

/** The expression for a query, or null when it is not valid. */
export function findExpression(query: FindQuery): RegExp | null {
  const source = query.regexp
    ? query.search
    : query.search.replace(/[.*+?^${}()|[\]\\/-]/gu, (character) =>
        character === "-" || character === "/" ? character : `\\${character}`
      )
  const bounded = query.wholeWord
    ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
    : source
  const flags = query.caseSensitive ? "gm" : "gim"
  // Unicode mode rejects some harmless escapes such as `\-`, so an expression
  // that needs none of its features may also run without it.
  for (const candidate of query.wholeWord ? [`${flags}u`] : [`${flags}u`, flags]) {
    try {
      return new RegExp(bounded, candidate)
    } catch {
      // Try the next mode.
    }
  }
  return null
}

/** Matches inside each text block. Formatting does not split a match. */
export function findMatches(doc: ProseMirrorNode, query: FindQuery | null): FindMatch[] {
  const expression = query?.search ? findExpression(query) : null
  if (!expression) return []

  const matches: FindMatch[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    const { text, positionAt } = searchableText(node, pos + 1)
    expression.lastIndex = 0
    for (let result = expression.exec(text); result; result = expression.exec(text)) {
      if (result[0].length === 0) {
        // An empty match such as `x*` has nothing to select or replace.
        expression.lastIndex += 1
        continue
      }
      matches.push({
        from: positionAt(result.index),
        to: positionAt(result.index + result[0].length - 1) + 1,
        result
      })
    }
    return false
  })
  return matches
}

function searchableText(
  textblock: ProseMirrorNode,
  contentStart: number
): { text: string; positionAt: (index: number) => number } {
  let text = ""
  const segments: Array<{ index: number; pos: number }> = []
  textblock.forEach((child, offset) => {
    // Link markers are editor chrome between a link and the text around it.
    if (child.type.name === "link_marker") return
    segments.push({ index: text.length, pos: contentStart + offset })
    if (child.isText) text += child.text ?? ""
    else text += child.type.name === "soft_break" || child.type.name === "hard_break" ? "\n" : "\uFFFC"
  })
  return {
    text,
    positionAt(index) {
      let low = 0
      let high = segments.length - 1
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        if (segments[middle]!.index <= index) low = middle
        else high = middle - 1
      }
      const segment = segments[low]!
      return segment.pos + index - segment.index
    }
  }
}

/** Expands `$&`, `$1`, `$<name>` and `$$` in a regular-expression replacement. */
export function expandReplacement(template: string, result: RegExpExecArray): string {
  return template.replace(/\$(?:(\$)|(&)|(\d{1,2})|<([^>]+)>)/gu, (token, dollar, whole, group, name) => {
    if (dollar) return "$"
    if (whole) return result[0]
    if (name) return result.groups && name in result.groups ? result.groups[name] ?? "" : token
    const digits = String(group)
    const index = Number(digits)
    if (index > 0 && index < result.length) return result[index] ?? ""
    // `$12` with fewer than twelve groups is group 1 followed by a literal 2.
    const first = Number(digits[0])
    if (digits.length === 2 && first > 0 && first < result.length) return `${result[first] ?? ""}${digits[1]}`
    return token
  })
}

function replaceMatch(
  transaction: Transaction,
  match: FindMatch,
  query: FindQuery,
  replacement: string
): void {
  const text = query.regexp ? expandReplacement(replacement, match.result) : replacement
  const schema = transaction.doc.type.schema
  // The new text keeps the formatting of the first replaced character.
  const marks = transaction.doc.nodeAt(match.from)?.marks ?? []
  if (text) transaction.replaceWith(match.from, match.to, schema.text(text, marks))
  else transaction.delete(match.from, match.to)
}

/** Replaces the current match and moves to the next one. One undo step. */
export function createReplaceActiveTransaction(state: EditorState, replacement: string): Transaction | null {
  const find = findReplaceKey.getState(state)
  const match = find?.matches[find.active]
  if (!find?.query || !match) return null

  const transaction = closeHistory(state.tr)
  replaceMatch(transaction, match, find.query, replacement)
  // Continue behind the replacement, so `a` to `aa` does not match itself.
  const after = transaction.mapping.map(match.to)
  const next = findMatches(transaction.doc, find.query)
  const index = next.findIndex((candidate) => candidate.from >= after)
  return transaction.setMeta(findReplaceKey, {
    type: "activate",
    index: index < 0 ? 0 : index
  } satisfies FindReplaceMeta)
}

/** Replaces every match. One undo step. */
export function createReplaceAllTransaction(state: EditorState, replacement: string): Transaction | null {
  const find = findReplaceKey.getState(state)
  if (!find?.query || find.matches.length === 0) return null

  const transaction = closeHistory(state.tr)
  // Backwards, so earlier positions stay valid.
  for (const match of [...find.matches].reverse()) {
    replaceMatch(transaction, match, find.query, replacement)
  }
  return transaction
}

export function setFindQuery(view: EditorView, query: FindQuery | null): void {
  view.dispatch(view.state.tr.setMeta(findReplaceKey, { type: "query", query } satisfies FindReplaceMeta))
  revealActiveMatch(view)
}

export function moveToMatch(view: EditorView, direction: 1 | -1): void {
  const find = findReplaceKey.getState(view.state)
  if (!find || find.matches.length === 0) return
  const index = (find.active + direction + find.matches.length) % find.matches.length
  view.dispatch(view.state.tr.setMeta(findReplaceKey, { type: "activate", index } satisfies FindReplaceMeta))
  revealActiveMatch(view)
}

export function replaceActiveMatch(view: EditorView, replacement: string): boolean {
  const transaction = createReplaceActiveTransaction(view.state, replacement)
  if (!transaction) return false
  view.dispatch(transaction)
  revealActiveMatch(view)
  return true
}

/** Returns how many matches were replaced. */
export function replaceAllMatches(view: EditorView, replacement: string): number {
  const count = findReplaceKey.getState(view.state)?.matches.length ?? 0
  const transaction = createReplaceAllTransaction(view.state, replacement)
  if (!transaction) return 0
  view.dispatch(transaction)
  return count
}

/** Ends the search with the caret behind the current match. */
export function closeFind(view: EditorView): void {
  const find = findReplaceKey.getState(view.state)
  const match = find?.matches[find.active]
  const transaction = view.state.tr.setMeta(findReplaceKey, { type: "query", query: null } satisfies FindReplaceMeta)
  if (match) transaction.setSelection(TextSelection.create(transaction.doc, match.to))
  view.dispatch(transaction)
  view.focus()
}

/** The selected text when it can seed a search: part of one line. */
export function selectedSearchText(state: EditorState): string {
  const { selection } = state
  if (!(selection instanceof TextSelection) || selection.empty || !selection.$from.sameParent(selection.$to)) return ""
  const text = state.doc.textBetween(selection.from, selection.to, "\n", (node) =>
    node.type.name === "link_marker" ? "" : "\n"
  )
  return text.includes("\n") ? "" : text
}

function revealActiveMatch(view: EditorView): void {
  const find = findReplaceKey.getState(view.state)
  const match = find?.matches[find.active]
  if (!match) return

  const collapsed = collapsibleHeadingsKey.getState(view.state)?.collapsed
  if (collapsed && collapsed.size > 0) {
    const block = view.state.doc.resolve(match.from).before(1)
    const remaining = [...collapsed].filter((headingPos) => {
      const heading = view.state.doc.nodeAt(headingPos)
      return !heading || block <= headingPos ||
        block >= findSectionEnd(view.state.doc, headingPos, Number(heading.attrs.level))
    })
    if (remaining.length !== collapsed.size) {
      view.dispatch(view.state.tr.setMeta(collapsibleHeadingsKey, { collapsed: new Set(remaining) }))
    }
  }

  const { node } = view.domAtPos(match.from)
  const element = node instanceof Element ? node : node.parentElement
  element?.scrollIntoView?.({ block: "nearest" })
  view.dom.querySelector(".rumi-find-match-active")?.scrollIntoView?.({ block: "center" })
}

function createState(
  doc: ProseMirrorNode,
  query: FindQuery | null,
  chooseActive: (matches: readonly FindMatch[]) => number
): FindReplaceState {
  const matches = findMatches(doc, query)
  const active = matches.length === 0
    ? -1
    : Math.max(0, Math.min(matches.length - 1, chooseActive(matches)))
  return {
    query,
    matches,
    active,
    invalid: Boolean(query?.search) && findExpression(query!) === null,
    decorations: decorate(doc, matches, active)
  }
}

function decorate(doc: ProseMirrorNode, matches: readonly FindMatch[], active: number): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty
  // Keep the highlighted window around the current match in very large results.
  const start = Math.max(0, Math.min(active - MAX_HIGHLIGHTED_MATCHES / 2, matches.length - MAX_HIGHLIGHTED_MATCHES))
  return DecorationSet.create(doc, matches
    .slice(start, start + MAX_HIGHLIGHTED_MATCHES)
    .map((match, index) => Decoration.inline(match.from, match.to, {
      class: start + index === active ? "rumi-find-match rumi-find-match-active" : "rumi-find-match"
    })))
}

function firstMatchFrom(matches: readonly FindMatch[], pos: number): number {
  const index = matches.findIndex((match) => match.from >= pos)
  return index < 0 ? 0 : index
}

export function findReplacePlugin(
  options: { onChange?: (state: FindReplaceState) => void } = {}
): Plugin<FindReplaceState> {
  // Reloading a page changed elsewhere rebuilds the editor state with the same
  // plugins; an open search continues in the new document.
  let currentQuery: FindQuery | null = null

  return new Plugin<FindReplaceState>({
    key: findReplaceKey,
    state: {
      init: (_config, state) => createState(state.doc, currentQuery, () => 0),
      apply(transaction, value) {
        const meta = transaction.getMeta(findReplaceKey) as FindReplaceMeta | undefined
        if (meta?.type === "query") {
          currentQuery = meta.query
          // Refining a search stays at the current match; a new one starts at the caret.
          const anchor = value.matches[value.active]?.from ?? transaction.selection.from
          return createState(transaction.doc, meta.query, (matches) => firstMatchFrom(matches, anchor))
        }
        if (!value.query) return value
        if (transaction.docChanged) {
          const anchor = value.matches[value.active]?.from
          return createState(transaction.doc, value.query, (matches) => meta?.type === "activate"
            ? meta.index
            : anchor === undefined ? 0 : firstMatchFrom(matches, transaction.mapping.map(anchor, -1)))
        }
        if (meta?.type === "activate" && value.matches[meta.index]) {
          return {
            ...value,
            active: meta.index,
            decorations: decorate(transaction.doc, value.matches, meta.index)
          }
        }
        return value
      }
    },
    props: {
      decorations: (state) => findReplaceKey.getState(state)?.decorations
    },
    view() {
      return {
        update(view, previousState) {
          const next = findReplaceKey.getState(view.state)
          if (next && next !== findReplaceKey.getState(previousState)) options.onChange?.(next)
        }
      }
    }
  })
}
