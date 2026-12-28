// @ts-nocheck -- functionality-first migration from the proven Rumi editor
import { keymap } from "prosemirror-keymap"
import { undoInputRule } from "prosemirror-inputrules"
import { Schema, type Node as ProseMirrorNode } from "prosemirror-model"
import { Command, EditorState, NodeSelection, TextSelection } from "prosemirror-state"
import {
  setBlockType,
  chainCommands,
  exitCode,
  newlineInCode,
  createParagraphNear,
  liftEmptyBlock,
  splitBlock,
  wrapIn
} from "prosemirror-commands"
import { goToNextCell } from "prosemirror-tables"
import { closeHistory } from "prosemirror-history"
import {
  redoEditorChange,
  undoEditorChange
} from "./editorHistory"
import {
  duplicateBlocks,
  moveBlocks,
  multiBlockSelectionKey,
  selectAllBlocksInStages
} from "./plugins/multiBlockSelection"
import { toggleInlineMark } from "./plugins/inlineFormatting"
import {
  BLOCK_CONTEXT_MENU_INTENT_META,
  type BlockContextMenuIntent
} from "./plugins/blockContextMenuModel"
import { createCaretlessBlankBlockDeletionTransaction } from "./inactiveBlockSelection"
import { insertAdjacentParagraphCommand } from "./plugins/topToolbarActions"
import { openSelectionToolbarLinkEditor } from "./plugins/selectionToolbar"
import { unlinkSelectedLinkMarker } from "./plugins/linkPlugin"
import { migratedEditorPlatform } from "./platform"

const mac = typeof navigator !== "undefined" ? /Mac|iP(hone|[oa]d)/.test(navigator.platform) : false

export function formatLocalDate(now: Date, includeTime = false): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return includeTime ? `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}` : date
}

export function insertCurrentDate(includeTime = false): Command {
  return (state, dispatch) => {
    if (dispatch) dispatch(closeHistory(state.tr).insertText(formatLocalDate(new Date(), includeTime)).scrollIntoView())
    return true
  }
}

export function exitCodeOnEmptyLine(state: EditorState, dispatch?: (tr: any) => void): boolean {
  const { $from, empty } = state.selection
  if (!empty || !$from.parent.type.spec.code || $from.parentOffset !== $from.parent.content.size) return false
  // Only a trailing empty line after code exits; Enter in a new, empty block adds a line.
  if (!$from.parent.textContent.endsWith("\n")) return false
  if (dispatch) {
    const tr = closeHistory(state.tr)
    tr.delete($from.pos - 1, $from.pos)
    exitCode(state.apply(tr), (next) => {
      // Keep removal of the trailing empty line and paragraph insertion atomic.
      for (const step of next.steps) tr.step(step)
      tr.setSelection(TextSelection.create(tr.doc, next.selection.from, next.selection.to))
    })
    dispatch(tr.scrollIntoView())
  }
  return true
}

// When cursor is on a horizontal_rule (NodeSelection), insert a paragraph after it (Enter)
function exitHorizontalRuleEnter(schema: Schema): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof NodeSelection)) return false
    const node = state.doc.nodeAt(selection.from)
    if (!node || node.type !== schema.nodes.horizontal_rule) return false
    if (dispatch) {
      const pos = selection.to
      const paragraph = schema.nodes.paragraph.create()
      const tr = state.tr.insert(pos, paragraph)
      tr.setSelection(TextSelection.create(tr.doc, pos + 1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

// When cursor is on a horizontal_rule (NodeSelection), ArrowDown navigates to next block
// or does nothing if there's no next block (don't insert paragraph)
function arrowDownFromHorizontalRule(schema: Schema): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof NodeSelection)) return false
    const node = state.doc.nodeAt(selection.from)
    if (!node || node.type !== schema.nodes.horizontal_rule) return false
    // Check if there's a block after the HR
    const afterPos = selection.to
    if (afterPos >= state.doc.content.size) return true // no next block, consume but do nothing
    if (dispatch) {
      const nextNode = state.doc.nodeAt(afterPos)
      let tr: ReturnType<typeof state.tr>
      if (nextNode && nextNode.type === schema.nodes.horizontal_rule) {
        // Next block is also an HR — select it as NodeSelection
        tr = state.tr.setSelection(NodeSelection.create(state.doc, afterPos))
      } else {
        // Move cursor to start of next block's text content
        tr = state.tr.setSelection(TextSelection.create(state.doc, afterPos + 1))
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

export function removeEmptyParagraphBlock(schema: Schema): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof TextSelection) || !selection.empty) return false
    const { $from } = selection
    if (
      $from.depth !== 1 ||
      $from.parent.type !== schema.nodes.paragraph ||
      $from.parent.content.size !== 0 ||
      state.doc.childCount <= 1
    ) return false

    const blockStart = $from.before(1)
    const previousNode = state.doc.resolve(blockStart).nodeBefore

    const caretlessTransaction =
      createCaretlessBlankBlockDeletionTransaction(state, blockStart)
    if (caretlessTransaction) {
      if (dispatch) {
        dispatch(caretlessTransaction)
      }
      return true
    }

    if (dispatch) {
      const transaction = state.tr.delete(blockStart, blockStart + $from.parent.nodeSize)
      const boundary = Math.min(blockStart, transaction.doc.content.size)
      transaction.setSelection(TextSelection.near(
        transaction.doc.resolve(boundary),
        previousNode ? -1 : 1
      ))
      dispatch(transaction.scrollIntoView())
    }
    return true
  }
}

export function resetEmptyFormattedBlock(schema: Schema): Command {
  const resettableTypes = new Set([
    schema.nodes.heading,
    schema.nodes.code_block,
    schema.nodes.mermaid,
    schema.nodes.bullet_item,
    schema.nodes.numbered_item,
    schema.nodes.task_item,
    schema.nodes.blockquote
  ].filter(Boolean))

  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof TextSelection) || !selection.empty) return false

    const { $from } = selection
    if ($from.depth < 1) return false

    const block = $from.node(1)
    if (!resettableTypes.has(block.type)) return false

    const isEmptyTextBlock = block.isTextblock && block.content.size === 0
    const isEmptyBlockquote =
      block.type === schema.nodes.blockquote &&
      block.childCount === 1 &&
      block.firstChild?.type === schema.nodes.paragraph &&
      block.firstChild.content.size === 0
    if (!isEmptyTextBlock && !isEmptyBlockquote) return false

    if (dispatch) {
      const blockStart = $from.before(1)
      const transaction = state.tr.replaceWith(
        blockStart,
        blockStart + block.nodeSize,
        schema.nodes.paragraph.create()
      )
      transaction.setSelection(TextSelection.create(
        transaction.doc,
        blockStart + 1
      ))
      dispatch(transaction.scrollIntoView())
    }
    return true
  }
}

function getFlatListItemTypes(schema: Schema) {
  return [
    schema.nodes.bullet_item,
    schema.nodes.numbered_item,
    schema.nodes.task_item
  ].filter(Boolean)
}

const MAX_FLAT_LIST_INDENT = 4

interface FlatListIndentTarget {
  node: ProseMirrorNode
  pos: number
}

function selectedFlatListIndentTargets(
  state: EditorState,
  schema: Schema
): {
  explicitSelection: ReturnType<typeof multiBlockSelectionKey.getState> | null
  isMultiBlockSelection: boolean
  targets: FlatListIndentTarget[]
} {
  const itemTypes = new Set(getFlatListItemTypes(schema))
  const explicitSelection = multiBlockSelectionKey.getState(state)

  if (explicitSelection?.selectedBlocks.length) {
    const targets = [...new Set(explicitSelection.selectedBlocks)]
      .sort((left, right) => left - right)
      .map((pos) => ({ node: state.doc.nodeAt(pos), pos }))
      .filter((target): target is FlatListIndentTarget =>
        Boolean(target.node && itemTypes.has(target.node.type))
      )
    return {
      explicitSelection,
      isMultiBlockSelection: explicitSelection.selectedBlocks.length > 1,
      targets
    }
  }

  if (state.selection instanceof TextSelection && !state.selection.empty) {
    const targets: FlatListIndentTarget[] = []
    let selectedBlockCount = 0
    state.doc.forEach((node, pos) => {
      if (
        pos >= state.selection.to ||
        pos + node.nodeSize <= state.selection.from
      ) return

      selectedBlockCount += 1
      if (itemTypes.has(node.type)) {
        targets.push({ node, pos })
      }
    })
    return {
      explicitSelection: null,
      isMultiBlockSelection: selectedBlockCount > 1,
      targets
    }
  }

  const { $from } = state.selection
  const pos = $from.depth > 0 ? $from.before(1) : state.selection.from
  const node = state.doc.nodeAt(pos)
  return {
    explicitSelection: null,
    isMultiBlockSelection: false,
    targets: node && itemTypes.has(node.type) ? [{ node, pos }] : []
  }
}

function preferMultiBlockListIndent(
  schema: Schema,
  command: Command
): Command {
  return (state, dispatch) => {
    const selection = selectedFlatListIndentTargets(state, schema)
    if (!selection.isMultiBlockSelection || selection.targets.length === 0) {
      return false
    }
    return command(state, dispatch)
  }
}

function nextFlatListIndent(
  currentIndent: number,
  direction: 1 | -1,
  maxIndent: number
): number {
  if (direction > 0) {
    return currentIndent >= Math.min(MAX_FLAT_LIST_INDENT, maxIndent)
      ? currentIndent
      : currentIndent + 1
  }
  return currentIndent <= 0 ? currentIndent : currentIndent - 1
}

/**
 * An item can nest one level below the list item above it, which is all that
 * Markdown can store. Blank paragraphs do not end a list.
 */
function maxListIndentAt(
  doc: ProseMirrorNode,
  pos: number,
  nextIndents: ReadonlyMap<number, number>
): number {
  const $pos = doc.resolve(pos)
  let previousPos = pos
  for (let index = $pos.index() - 1; index >= 0; index -= 1) {
    const previous = $pos.parent.child(index)
    previousPos -= previous.nodeSize
    if (previous.type.name === "paragraph" && previous.content.size === 0) continue
    if (previous.attrs.indent === undefined) return 0
    return (nextIndents.get(previousPos) ?? (Number(previous.attrs.indent) || 0)) + 1
  }
  return 0
}

function adjustFlatListItemIndent(
  schema: Schema,
  direction: 1 | -1
): Command {
  return (state, dispatch) => {
    const { explicitSelection, targets } = selectedFlatListIndentTargets(state, schema)
    const nextIndents = new Map<number, number>()
    const changes = [...targets]
      .sort((left, right) => left.pos - right.pos)
      .map((target) => {
        const currentIndent = Number(target.node.attrs.indent) || 0
        const maxIndent = maxListIndentAt(state.doc, target.pos, nextIndents)
        const indent = nextFlatListIndent(currentIndent, direction, maxIndent)
        nextIndents.set(target.pos, indent)
        return { ...target, indent }
      })
      .filter((target) => target.indent !== (Number(target.node.attrs.indent) || 0))

    // Tab on an item that cannot nest deeper does nothing, but is still handled:
    // otherwise the browser would move focus out of the editor.
    if (changes.length === 0) return direction > 0 && targets.length > 0

    if (dispatch) {
      const transaction = state.tr
      for (const { node, pos, indent } of changes) {
        transaction.setNodeMarkup(transaction.mapping.map(pos), undefined, {
          ...node.attrs,
          indent
        })
      }

      if (explicitSelection) {
        const selectedBlocks = explicitSelection.selectedBlocks.map((pos) =>
          transaction.mapping.map(pos)
        )
        const anchorBlock = explicitSelection.anchorBlock === null
          ? null
          : transaction.mapping.map(explicitSelection.anchorBlock)
        transaction
          .setMeta(multiBlockSelectionKey, {
            selectedBlocks,
            anchorBlock
          })
          .setMeta("multiBlockKeep", true)

        const activeBlock = state.selection instanceof NodeSelection &&
          explicitSelection.selectedBlocks.includes(state.selection.from)
          ? transaction.mapping.map(state.selection.from)
          : anchorBlock ?? selectedBlocks[0]
        if (activeBlock !== undefined && transaction.doc.nodeAt(activeBlock)) {
          transaction.setSelection(NodeSelection.create(transaction.doc, activeBlock))
        }
      }

      dispatch(
        explicitSelection
          ? transaction
          : transaction.scrollIntoView()
      )
    }
    return true
  }
}

export function splitFlatListItem(schema: Schema): Command {
  const itemTypes = getFlatListItemTypes(schema)

  return (state, dispatch) => {
    const { $from } = state.selection
    const parent = $from.parent
    const itemType = itemTypes.find((type) => parent.type === type)
    if (!itemType) return false

    if (!state.selection.empty) {
      if (dispatch) dispatch(state.tr.deleteSelection())
      return true
    }

    const attrs: Record<string, unknown> = { indent: parent.attrs.indent || 0 }
    if (itemType === schema.nodes.task_item) attrs.checked = false

    if (dispatch) {
      const blockStart = $from.before()
      const blockEnd = $from.after()
      const transaction = state.tr

      if ($from.parentOffset === parent.content.size) {
        transaction.insert(blockEnd, itemType.create(attrs))
        transaction.setSelection(TextSelection.create(transaction.doc, blockEnd + 1))
      } else {
        const currentItem = itemType.create({ ...parent.attrs }, parent.cut(0, $from.parentOffset).content)
        const newItem = itemType.create(attrs, parent.cut($from.parentOffset).content)

        transaction.replaceWith(blockStart, blockEnd, [currentItem, newItem])
        transaction.setSelection(TextSelection.create(
          transaction.doc,
          blockStart + currentItem.nodeSize + 1
        ))
      }

      dispatch(transaction.scrollIntoView())
    }
    return true
  }
}

export function insertLiteralNewlineInCode(schema: Schema): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (
      !(selection instanceof TextSelection) ||
      !selection.$from.parent.type.spec.code ||
      !selection.$to.parent.type.spec.code ||
      selection.$from.parent !== selection.$to.parent
    ) {
      return false
    }

    if (dispatch) {
      dispatch(
        state.tr
          .insertText("\n", selection.from, selection.to)
          .scrollIntoView()
      )
    }
    return true
  }
}

export function moveToCodeBoundary(
  direction: "start" | "end"
): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof TextSelection) || !selection.empty) return false

    const { $from } = selection
    if (!$from.parent.type.spec.code) return false

    const boundary = direction === "start" ? $from.start() : $from.end()
    if (selection.from === boundary) {
      // At the block boundary, preserve the platform's native command-arrow
      // behavior so the next press reaches the document boundary.
      return false
    }

    dispatch?.(
      state.tr
        .setSelection(TextSelection.create(state.doc, boundary))
        .scrollIntoView()
    )
    return true
  }
}

export function convertCodeFenceOnEnter(schema: Schema): Command {
  return (state, dispatch) => {
    const { selection } = state
    if (!(selection instanceof TextSelection) || !selection.empty) return false

    const { $from } = selection
    if (
      $from.depth !== 1 ||
      $from.parent.type !== schema.nodes.paragraph ||
      $from.parentOffset !== $from.parent.content.size
    ) return false

    const match = /^```([^`\s]*)$/u.exec($from.parent.textContent)
    if (!match || !schema.nodes.code_block) return false

    const language = match[1]?.toLocaleLowerCase() || null
    const blockStart = $from.before(1)
    const block = language === "mermaid" && schema.nodes.mermaid
      ? schema.nodes.mermaid.create({ mode: "edit" })
      : schema.nodes.code_block.create({ language })

    if (dispatch) {
      const transaction = state.tr.replaceWith(
        blockStart,
        blockStart + $from.parent.nodeSize,
        block
      )
      transaction.setSelection(TextSelection.create(transaction.doc, blockStart + 1))
      dispatch(closeHistory(transaction).scrollIntoView())
    }
    return true
  }
}

function stagedBlockSelection(
  contextMenuIntent: BlockContextMenuIntent
): Command {
  return (state, dispatch) => selectAllBlocksInStages(
    state,
    dispatch
      ? (transaction) => {
          transaction.setMeta(
            BLOCK_CONTEXT_MENU_INTENT_META,
            contextMenuIntent
          )
          dispatch(transaction)
        }
      : undefined
  )
}

const toggleBlockContextMenu: Command = (state, dispatch) => {
  const selectedBlocks =
    multiBlockSelectionKey.getState(state)?.selectedBlocks ?? []
  if (selectedBlocks.length === 0) {
    return stagedBlockSelection("toggle")(state, dispatch)
  }

  dispatch?.(
    state.tr.setMeta(BLOCK_CONTEXT_MENU_INTENT_META, "toggle")
  )
  return true
}

const requestBlockMove: Command = (_state, dispatch) => {
  const request = migratedEditorPlatform().requestBlockMove
  if (!request) return false
  return dispatch ? request() : true
}

function buildKeymap(schema: Schema) {
  const keys: { [key: string]: Command } = {}

  // History
  keys["Mod-z"] = chainCommands(undoInputRule, undoEditorChange)
  keys["Shift-Mod-z"] = redoEditorChange
  if (!mac) keys["Mod-y"] = redoEditorChange

  // Marks
  if (schema.marks.bold) {
    keys["Mod-b"] = toggleInlineMark(schema.marks.bold)
    keys["Mod-B"] = toggleInlineMark(schema.marks.bold)
  }
  if (schema.marks.italic) {
    keys["Mod-i"] = toggleInlineMark(schema.marks.italic)
    keys["Mod-I"] = toggleInlineMark(schema.marks.italic)
  }
  if (schema.marks.underline) {
    keys["Mod-u"] = toggleInlineMark(schema.marks.underline)
    keys["Mod-U"] = toggleInlineMark(schema.marks.underline)
  }
  if (schema.marks.strikethrough) {
    keys["Mod-Shift-s"] = toggleInlineMark(schema.marks.strikethrough)
    keys["Mod-Shift-S"] = toggleInlineMark(schema.marks.strikethrough)
  }
  if (schema.marks.code) {
    keys["Mod-e"] = toggleInlineMark(schema.marks.code)
    keys["Mod-E"] = toggleInlineMark(schema.marks.code)
  }
  if (schema.marks.highlight) {
    keys["Mod-Shift-h"] = toggleInlineMark(schema.marks.highlight)
    keys["Mod-Shift-H"] = toggleInlineMark(schema.marks.highlight)
  }
  if (schema.marks.link) {
    keys["Mod-Shift-k"] = openSelectionToolbarLinkEditor
    keys["Mod-Shift-K"] = openSelectionToolbarLinkEditor
  }

  // Block types
  if (schema.nodes.heading) {
    keys["Mod-Alt-1"] = setBlockType(schema.nodes.heading, { level: 1 })
    keys["Mod-Alt-2"] = setBlockType(schema.nodes.heading, { level: 2 })
    keys["Mod-Alt-3"] = setBlockType(schema.nodes.heading, { level: 3 })
  }
  if (schema.nodes.paragraph) {
    keys["Mod-Alt-0"] = setBlockType(schema.nodes.paragraph)
  }

  // Block-level editing. Movement intentionally uses Control on every
  // platform rather than Mod so macOS matches Windows and Linux here.
  keys["Ctrl-Shift-ArrowUp"] = moveBlocks("up")
  keys["Ctrl-Shift-ArrowDown"] = moveBlocks("down")
  keys["Mod-d"] = duplicateBlocks
  keys["Mod-D"] = duplicateBlocks
  keys["Mod-Shift-m"] = requestBlockMove
  keys["Mod-Shift-M"] = requestBlockMove
  keys["Mod-a"] = stagedBlockSelection("close")
  keys["Mod-/"] = toggleBlockContextMenu
  const deleteSelectionOrEmptyBlock = chainCommands(
    unlinkSelectedLinkMarker(schema),
    resetEmptyFormattedBlock(schema),
    removeEmptyParagraphBlock(schema)
  )
  keys["Backspace"] = deleteSelectionOrEmptyBlock
  keys["Delete"] = deleteSelectionOrEmptyBlock
  keys["Mod-Backspace"] = deleteSelectionOrEmptyBlock
  keys["Mod-Delete"] = deleteSelectionOrEmptyBlock
  keys["Mod-ArrowUp"] = moveToCodeBoundary("start")
  keys["Mod-ArrowDown"] = moveToCodeBoundary("end")

  // Indent flat list item (Tab)
  const indentFlatListItem = adjustFlatListItemIndent(schema, 1)

  // Outdent flat list item (Shift-Tab)
  const outdentFlatListItem = adjustFlatListItemIndent(schema, -1)

  // Enter key: ordered by priority
  keys["Mod-;"] = insertCurrentDate()
  keys["Shift-Mod-;"] = insertCurrentDate(true)
  keys["Mod-:"] = insertCurrentDate(true)
  keys["Enter"] = chainCommands(
    exitHorizontalRuleEnter(schema),
    convertCodeFenceOnEnter(schema),
    exitCodeOnEmptyLine,
    newlineInCode,
    splitFlatListItem(schema),
    liftEmptyBlock,
    createParagraphNear,
    splitBlock
  )

  // ArrowDown on HR: navigate to next block (don't insert paragraph)
  if (schema.nodes.horizontal_rule) {
    keys["ArrowDown"] = arrowDownFromHorizontalRule(schema)
  }

  // Insert tab in code block
  const insertTabInCode: Command = (state, dispatch) => {
    const { $from, $to } = state.selection
    if (!$from.parent.type.spec.code || $from.parent !== $to.parent) return false

    if (dispatch) {
      dispatch(state.tr.insertText("\t").scrollIntoView())
    }
    return true
  }

  // Multi-block list ranges must be resolved before the native selection's
  // head can make a mixed range look like a single code block or table cell.
  // Single-block code, table, and list behavior keeps its established order.
  keys["Tab"] = chainCommands(
    preferMultiBlockListIndent(schema, indentFlatListItem),
    insertTabInCode,
    goToNextCell(1),
    indentFlatListItem
  )
  keys["Shift-Tab"] = chainCommands(
    preferMultiBlockListIndent(schema, outdentFlatListItem),
    goToNextCell(-1),
    outdentFlatListItem
  )

  // Blockquote
  if (schema.nodes.blockquote) {
    keys["Mod-Shift-."] = wrapIn(schema.nodes.blockquote)
  }

  // Hard break
  if (schema.nodes.hard_break) {
    const br = schema.nodes.hard_break
    const insertHardBreak: Command = (state, dispatch) => {
      if (dispatch) {
        dispatch(state.tr.replaceSelectionWith(br.create()).scrollIntoView())
      }
      return true
    }
    keys["Shift-Enter"] = chainCommands(
      insertLiteralNewlineInCode(schema),
      insertHardBreak
    )
  }

  // Structural insertion. In code, Mod-Enter retains its established exit
  // behavior, which is the same semantic result as adding a block afterward.
  const addAfter = insertAdjacentParagraphCommand("after")
  keys["Shift-Mod-Enter"] = insertAdjacentParagraphCommand("before")
  keys["Mod-Enter"] = schema.nodes.code_block
    ? chainCommands(exitCode, addAfter)
    : addAfter

  return keymap(keys)
}

export { buildKeymap }
