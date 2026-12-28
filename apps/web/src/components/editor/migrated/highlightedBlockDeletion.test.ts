// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { EditorState } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import { history } from "prosemirror-history"
import { inactiveBlockSelectionPlugin } from "./inactiveBlockSelection"
import { buildKeymap } from "./keymap"
import { parseMarkdown, serializeMarkdown } from "./markdown"
import { multiBlockSelectionKey, multiBlockSelectionPlugin } from "./plugins/multiBlockSelection"
import { structuralCaretPlugin } from "./plugins/structuralCaret"
import { schema } from "./schema"
import { structuralCaretAtBlock } from "./structuralCaretSelection"

let view: EditorView | null = null

function editor(markdown: string): EditorView {
  view = new EditorView(document.body.appendChild(document.createElement("div")), {
    state: EditorState.create({
      doc: parseMarkdown(markdown, schema),
      plugins: [
        inactiveBlockSelectionPlugin(), structuralCaretPlugin(), multiBlockSelectionPlugin(schema),
        buildKeymap(schema), history()
      ]
    })
  })
  return view
}

const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }))
const markdownOf = (current: EditorView) => serializeMarkdown(current.state.doc).trim()

function highlight(current: EditorView, ...indexes: number[]): void {
  const positions: number[] = []
  current.state.doc.forEach((_node, position) => positions.push(position))
  const selectedBlocks = indexes.map((index) => positions[index]!)
  current.dispatch(current.state.tr
    .setMeta(multiBlockSelectionKey, { selectedBlocks, anchorBlock: selectedBlocks[0] })
    .setMeta("multiBlockKeep", true))
}

afterEach(() => {
  view?.destroy()
  view = null
  document.body.innerHTML = ""
})

describe("deleting highlighted blocks", () => {
  it.each(["Delete", "Backspace"])("%s removes them, not the divider beside the caret", (key) => {
    const current = editor("One\n\n---\n\nTwo\n\nThree")
    current.dispatch(current.state.tr.setSelection(structuralCaretAtBlock(current.state.doc, 5, "after")))
    highlight(current, 2, 3)
    press(current.dom, key)
    expect(markdownOf(current)).toBe("One\n\n---")
  })

  it("can be undone and redone at once, without a caret in the text", () => {
    const current = editor("One\n\nTwo\n\nThree")
    highlight(current, 1)
    press(current.dom, "Delete")
    expect(markdownOf(current)).toBe("One\n\nThree")
    expect(document.activeElement).toBe(document.body)

    press(document.body, "z", { ctrlKey: true })
    expect(markdownOf(current)).toBe("One\n\nTwo\n\nThree")
    expect(document.activeElement).toBe(current.dom)
  })

  it("leaves undo to a text field in use", () => {
    const current = editor("One\n\nTwo")
    highlight(current, 1)
    press(current.dom, "Delete")
    const field = document.body.appendChild(document.createElement("input"))
    field.focus()
    press(field, "z", { ctrlKey: true })
    expect(markdownOf(current)).toBe("One")
  })
})
