import {
  NodeSelection,
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction
} from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { redoEditorChange, undoEditorChange } from "./editorHistory"
import {
  structuralCaretAtBlock,
  supportsStructuralCaret
} from "./structuralCaretSelection"

export const INACTIVE_BLOCK_SELECTION_CLASS = "rumi-inactive-block-selection"
export const inactiveBlockSelectionKey = new PluginKey<boolean>(
  "inactiveBlockSelection"
)

const INACTIVE_BOUNDARY_BLOCKS = new Set(["file_embed"])

export function createCaretlessBlankBlockDeletionTransaction(
  state: EditorState,
  blockPos: number,
  options: { scrollIntoView?: boolean } = {}
): Transaction | null {
  const block = state.doc.nodeAt(blockPos)
  if (
    !block ||
    block.type !== state.schema.nodes.paragraph ||
    block.content.size !== 0
  ) return null

  const previousNode = state.doc.resolve(blockPos).nodeBefore
  if (!previousNode) return null

  const previousPos = blockPos - previousNode.nodeSize
  const transaction = state.tr.delete(blockPos, blockPos + block.nodeSize)
  if (supportsStructuralCaret(previousNode)) {
    transaction.setSelection(
      structuralCaretAtBlock(transaction.doc, previousPos, "after")
    )
  } else if (INACTIVE_BOUNDARY_BLOCKS.has(previousNode.type.name)) {
    transaction.setSelection(NodeSelection.create(transaction.doc, previousPos))
    transaction.setMeta(inactiveBlockSelectionKey, true)
  } else {
    return null
  }
  return options.scrollIntoView === false ? transaction : transaction.scrollIntoView()
}

export function transactionLeavesEditorInactive(
  transaction: Transaction
): boolean {
  return transaction.getMeta(inactiveBlockSelectionKey) === true
}

function blurInactiveEditor(view: EditorView) {
  view.dom.blur()
  view.dom.ownerDocument.getSelection()?.removeAllRanges()
}

export function inactiveBlockSelectionPlugin() {
  return new Plugin<boolean>({
    key: inactiveBlockSelectionKey,

    state: {
      init: () => false,
      apply(transaction, inactive) {
        const explicitState = transaction.getMeta(inactiveBlockSelectionKey)
        if (typeof explicitState === "boolean") return explicitState
        if (transaction.selectionSet) return false
        return inactive
      }
    },

    props: {
      attributes(state) {
        return inactiveBlockSelectionKey.getState(state)
          ? { class: INACTIVE_BLOCK_SELECTION_CLASS }
          : {}
      },

      handleDOMEvents: {
        mousedown(view) {
          if (!inactiveBlockSelectionKey.getState(view.state)) return false
          view.dispatch(
            view.state.tr
              .setMeta(inactiveBlockSelectionKey, false)
              .setMeta("addToHistory", false)
          )
          return false
        },

        focus(view) {
          if (!inactiveBlockSelectionKey.getState(view.state)) return false
          queueMicrotask(() => {
            if (inactiveBlockSelectionKey.getState(view.state)) {
              blurInactiveEditor(view)
            }
          })
          return false
        }
      }
    },

    view(editorView) {
      const { ownerDocument } = editorView.dom
      // Deleting or moving highlighted blocks leaves no caret and no focus, but
      // undo has to bring them back without clicking into the text first.
      const onKeyDown = (event: KeyboardEvent) => {
        const active = ownerDocument.activeElement
        if (
          event.defaultPrevented || event.isComposing || !editorView.editable ||
          !inactiveBlockSelectionKey.getState(editorView.state) ||
          (active && active !== ownerDocument.body) ||
          event.key.toLowerCase() !== "z" || event.altKey || event.metaKey === event.ctrlKey
        ) return
        const command = event.shiftKey ? redoEditorChange : undoEditorChange
        if (!command(editorView.state, editorView.dispatch)) return
        event.preventDefault()
        if (!inactiveBlockSelectionKey.getState(editorView.state)) editorView.focus()
      }
      ownerDocument.addEventListener("keydown", onKeyDown)

      return {
        destroy: () => ownerDocument.removeEventListener("keydown", onKeyDown),
        update(currentView, previousState) {
          const wasInactive =
            inactiveBlockSelectionKey.getState(previousState) ?? false
          const isInactive =
            inactiveBlockSelectionKey.getState(currentView.state) ?? false
          if (isInactive && !wasInactive) {
            blurInactiveEditor(currentView)
          }
        }
      }
    }
  })
}
