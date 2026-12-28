import { history, redo, undo } from "prosemirror-history"
import { EditorState, TextSelection, type Transaction } from "prosemirror-state"
import { describe, expect, it } from "vitest"
import { findStatus, isFindReplaceShortcut } from "../FindReplacePanel"
import { parseMarkdown, serializeMarkdown } from "../markdown"
import { schema } from "../schema"
import {
  createReplaceActiveTransaction,
  createReplaceAllTransaction,
  expandReplacement,
  findMatches,
  findReplaceKey,
  findReplacePlugin,
  selectedSearchText,
  type FindQuery
} from "./findReplace"

const base: FindQuery = { search: "", caseSensitive: false, wholeWord: false, regexp: false }

function searching(markdown: string, query: Partial<FindQuery>) {
  let state = EditorState.create({ doc: parseMarkdown(markdown, schema), plugins: [history(), findReplacePlugin()] })
  const dispatch = (transaction: Transaction) => { state = state.apply(transaction) }
  dispatch(state.tr.setMeta(findReplaceKey, { type: "query", query: { ...base, ...query } }))
  return {
    dispatch,
    get state() { return state },
    get find() { return findReplaceKey.getState(state)! },
    markdown: () => serializeMarkdown(state.doc),
    texts: () => findReplaceKey.getState(state)!.matches.map((match) => state.doc.textBetween(match.from, match.to))
  }
}

describe("find", () => {
  it("matches across formatting and links, in every kind of text block", () => {
    const editor = searching(
      "# One foo\n\n- f**o**o\n\n| foo |\n| --- |\n| x |\n\n```js\nfoo()\n```\n\nsee fo[o bar](https://example.com) end\n",
      { search: "foo" }
    )
    expect(editor.find.matches).toHaveLength(5)
    const link = searching("see [docs](https://example.com) now\n", { search: "docs now" })
    expect(link.find.matches).toHaveLength(1)
  })

  it("treats a plain search literally and honours case and whole words", () => {
    expect(searching("a.b axb (c) $1\n", { search: "a.b" }).texts()).toEqual(["a.b"])
    expect(searching("(c) - a/b [x]\n", { search: "- a/b [x]" }).texts()).toEqual(["- a/b [x]"])
    expect(searching("Foo foo\n", { search: "foo", caseSensitive: true }).find.matches).toHaveLength(1)
    expect(searching("cat concat cat_ été cat\n", { search: "cat", wholeWord: true }).find.matches).toHaveLength(2)
    expect(searching("été étés\n", { search: "été", wholeWord: true }).find.matches).toHaveLength(1)
  })

  it("supports expressions, skips empty matches and reports invalid ones", () => {
    expect(searching("a1 b22\n", { search: "\\d+", regexp: true }).texts()).toEqual(["1", "22"])
    expect(searching("aab\n", { search: "a*", regexp: true }).texts()).toEqual(["aa"])
    expect(searching("a-b\n", { search: "a\\-b", regexp: true }).texts()).toEqual(["a-b"])
    const invalid = searching("a(\n", { search: "(", regexp: true })
    expect(invalid.find.invalid).toBe(true)
    expect(findStatus(invalid.find)).toBe("Invalid expression")
  })

  it("starts at the caret and stays in place while the document changes", () => {
    const editor = searching("foo\n\nfoo\n\nfoo\n", {})
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 6)))
    editor.dispatch(editor.state.tr.setMeta(findReplaceKey, { type: "query", query: { ...base, search: "foo" } }))
    expect(findStatus(editor.find)).toBe("2 of 3")
    editor.dispatch(editor.state.tr.insertText("foo ", 1))
    expect(findStatus(editor.find)).toBe("3 of 4")
  })

  it("keeps an open search when the page is reloaded from outside", () => {
    const editor = searching("foo\n", { search: "foo" })
    const reloaded = EditorState.create({ doc: parseMarkdown("foo foo\n", schema), plugins: editor.state.plugins })
    expect(findReplaceKey.getState(reloaded)?.matches).toHaveLength(2)
  })
})

describe("replace", () => {
  it("replaces one match at a time, each its own undo step", () => {
    const editor = searching("a a a\n", { search: "a" })
    editor.dispatch(createReplaceActiveTransaction(editor.state, "aa")!)
    expect(editor.markdown()).toBe("aa a a\n")
    expect(editor.find.active).toBe(2)
    editor.dispatch(createReplaceActiveTransaction(editor.state, "b")!)
    expect(editor.markdown()).toBe("aa b a\n")
    undo(editor.state, editor.dispatch)
    expect(editor.markdown()).toBe("aa a a\n")
    undo(editor.state, editor.dispatch)
    expect(editor.markdown()).toBe("a a a\n")
  })

  it("replaces everything in one undo step, apart from earlier typing", () => {
    const editor = searching("**foo** and foo\n\n- foo\n", { search: "foo" })
    editor.dispatch(editor.state.tr.insertText("foo ", 1))
    editor.dispatch(createReplaceAllTransaction(editor.state, "bar")!)
    expect(editor.markdown()).toBe("**bar bar** and bar\n\n- bar\n")
    expect(editor.find.matches).toHaveLength(0)
    undo(editor.state, editor.dispatch)
    expect(editor.markdown()).toBe("**foo foo** and foo\n\n- foo\n")
    redo(editor.state, editor.dispatch)
    expect(editor.markdown()).toBe("**bar bar** and bar\n\n- bar\n")
  })

  it("expands groups only for expressions and can delete text", () => {
    const expression = searching("john smith\n", { search: "(\\w+) (?<last>\\w+)", regexp: true })
    expression.dispatch(createReplaceAllTransaction(expression.state, "$<last>, $1 $$ $&")!)
    expect(expression.markdown()).toBe("smith, john $ john smith\n")
    const literal = searching("cost\n", { search: "cost" })
    literal.dispatch(createReplaceAllTransaction(literal.state, "$1")!)
    expect(literal.markdown()).toBe("$1\n")
    const removal = searching("foo\n\nx foo\n", { search: "foo" })
    removal.dispatch(createReplaceAllTransaction(removal.state, "")!)
    expect(removal.state.doc.childCount).toBe(2)
    expect(expandReplacement("$12", /(a)/u.exec("a")!)).toBe("a2")
    expect(expandReplacement("$9", /(a)/u.exec("a")!)).toBe("$9")
  })

  it("does nothing without a match", () => {
    const editor = searching("a\n", { search: "zzz" })
    expect(createReplaceActiveTransaction(editor.state, "b")).toBeNull()
    expect(createReplaceAllTransaction(editor.state, "b")).toBeNull()
    expect(findMatches(editor.state.doc, null)).toEqual([])
  })
})

describe("find and replace panel", () => {
  it("opens with the primary modifier, Shift and F only", () => {
    const event = { code: "KeyF", key: "F", altKey: false, ctrlKey: false, metaKey: false, shiftKey: true, isComposing: false }
    expect(isFindReplaceShortcut({ ...event, metaKey: true })).toBe(true)
    expect(isFindReplaceShortcut({ ...event, ctrlKey: true })).toBe(true)
    expect(isFindReplaceShortcut({ ...event, ctrlKey: true, metaKey: true })).toBe(false)
    expect(isFindReplaceShortcut({ ...event, metaKey: true, shiftKey: false })).toBe(false)
  })

  it("starts from selected text on one line", () => {
    const doc = parseMarkdown("hello world\n\nnext\n", schema)
    const select = (from: number, to: number) =>
      selectedSearchText(EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }))
    expect(select(1, 6)).toBe("hello")
    expect(select(1, 16)).toBe("")
    expect(select(3, 3)).toBe("")
  })
})
