// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { EditorState, TextSelection } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import { history, undo } from "prosemirror-history"
import { blockMoveDestinations, blockMoveTarget } from "./BlockMoveDialog"
import { blockDropHint, blockDropTargetAt, blockDropTargetProps } from "./blockDropTarget"
import { inactiveBlockSelectionPlugin } from "./inactiveBlockSelection"
import { parseMarkdown, serializeMarkdown } from "./markdown"
import { blocksMarkdown, blocksToMove, moveBlocksTo, recordFromBlocks } from "./moveBlocks"
import { setMigratedEditorPlatform, type MigratedEditorDocument } from "./platform"
import { collapsibleHeadingsKey, collapsibleHeadingsPlugin } from "./plugins/collapsibleHeadings"
import { multiBlockSelectionKey, multiBlockSelectionPlugin } from "./plugins/multiBlockSelection"
import { schema } from "./schema"

const views: EditorView[] = []

function editor(markdown: string): EditorView {
  const view = new EditorView(document.body.appendChild(document.createElement("div")), {
    state: EditorState.create({
      doc: parseMarkdown(markdown, schema),
      plugins: [collapsibleHeadingsPlugin(), inactiveBlockSelectionPlugin(), multiBlockSelectionPlugin(schema), history()]
    })
  })
  views.push(view)
  return view
}

function positionsOf(view: EditorView): number[] {
  const positions: number[] = []
  view.state.doc.forEach((_node, position) => positions.push(position))
  return positions
}

const markdownOf = (view: EditorView) => serializeMarkdown(view.state.doc).trim()
const blocksOf = (markdown: string) => {
  const doc = parseMarkdown(markdown, schema)
  return Array.from({ length: doc.childCount }, (_, index) => doc.child(index))
}

function platform(api: Record<string, unknown>) {
  const onBlocksMoved = vi.fn()
  const onMessage = vi.fn()
  setMigratedEditorPlatform({
    api: api as never,
    databaseRefreshRevisions: {},
    workspaceKey: "/w",
    documentKey: "Source.md",
    documents: [],
    onBlocksMoved,
    onMessage
  })
  return { onBlocksMoved, onMessage }
}

afterEach(() => {
  for (const view of views.splice(0)) if (!view.isDestroyed) view.destroy()
  document.body.innerHTML = ""
})

describe("blocksToMove", () => {
  it("takes the block with the caret and its nested list items", () => {
    const view = editor("- one\n    - child\n- two\n\nEnd")
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    expect(blocksToMove(view.state).map((node) => node.textContent)).toEqual(["one", "child"])
  })

  it("takes every highlighted block, and the section of a collapsed heading", () => {
    const view = editor("# A\n\nhidden\n\n# B\n\nshown")
    const [a, , b] = positionsOf(view)
    view.dispatch(view.state.tr
      .setMeta(multiBlockSelectionKey, { selectedBlocks: [a, b], anchorBlock: a })
      .setMeta(collapsibleHeadingsKey, { collapsed: new Set([a]) }))
    expect(blocksToMove(view.state).map((node) => node.textContent)).toEqual(["A", "hidden", "B"])
  })

  it("writes a nested item as a top-level one", () => {
    const [, child, grandchild] = blocksOf("- one\n    - child\n        - deep")
    expect(blocksMarkdown([child!, grandchild!]).trim()).toBe("- child\n    - deep")
  })
})

describe("recordFromBlocks", () => {
  it("uses the first block as the name and keeps the rest", () => {
    expect(recordFromBlocks(blocksOf("- [ ] Buy milk\n\nTwo litres"))).toMatchObject({ name: "Buy milk" })
    expect(recordFromBlocks(blocksOf("- [ ] Buy milk\n\nTwo litres")).markdownBody.trim()).toBe("Two litres")
    expect(recordFromBlocks(blocksOf("## Plan")).markdownBody.trim()).toBe("")
  })

  it.each([
    ["formatting", "Buy **milk**", "Buy milk"],
    ["characters a file name cannot have", "What: now?", "What now"],
    ["a checked box", "- [x] Done", "Done"],
    ["a file extension", "notes.md", undefined],
    ["a database file name", "Tasks.db", undefined],
    ["a leading dot", ".hidden", "hidden"]
  ])("keeps the first block when its name would lose %s", (_reason, markdown, name) => {
    const record = recordFromBlocks(blocksOf(markdown))
    expect(record.name).toBe(name)
    expect(record.markdownBody.trim()).toBe(blocksMarkdown(blocksOf(markdown)).trim())
  })

  it("shortens a long name and keeps the whole text", () => {
    const text = "🚀".repeat(150)
    const record = recordFromBlocks(blocksOf(text))
    expect(new TextEncoder().encode(record.name).length).toBeLessThanOrEqual(200)
    expect(record.markdownBody.trim()).toBe(text)
  })

  it("leaves images and code unnamed", () => {
    expect(recordFromBlocks(blocksOf("```js\ncode\n```"))).toMatchObject({ markdownBody: expect.stringContaining("code") })
    expect(recordFromBlocks(blocksOf("```js\ncode\n```"))).not.toHaveProperty("name")
    expect(recordFromBlocks(blocksOf("![](.assets/a.png)"))).not.toHaveProperty("name")
  })
})

describe("moveBlocksTo", () => {
  const page = { kind: "page", path: "Target.md", title: "Target" } as const

  it("removes the blocks after the target was written, as one undo step", async () => {
    const view = editor("One\n\nTwo\n\nThree")
    let written = ""
    const { onBlocksMoved } = platform({
      appendToPage: async (request: { markdownBody: string }) => {
        written = markdownOf(view)
        expect(request).toMatchObject({ path: "Target.md", sourcePath: "Source.md" })
        expect(request.markdownBody.trim()).toBe("Two")
      }
    })
    expect(await moveBlocksTo(view, [view.state.doc.child(1)], page)).toBe(true)
    expect(written).toBe("One\n\nTwo\n\nThree")
    expect(markdownOf(view)).toBe("One\n\nThree")
    expect(onBlocksMoved).toHaveBeenCalledWith({ path: "Target.md", title: "Target", created: false, keptOriginals: false })
    undo(view.state, view.dispatch)
    expect(markdownOf(view)).toBe("One\n\nTwo\n\nThree")
  })

  it("keeps everything when writing fails", async () => {
    const view = editor("One\n\nTwo")
    const { onMessage, onBlocksMoved } = platform({ appendToPage: async () => { throw new Error("Offline") } })
    expect(await moveBlocksTo(view, [view.state.doc.child(0)], page)).toBe(false)
    expect(markdownOf(view)).toBe("One\n\nTwo")
    expect(onMessage).toHaveBeenCalledWith("Offline")
    expect(onBlocksMoved).not.toHaveBeenCalled()
  })

  it("keeps a block that was edited meanwhile, and follows the others", async () => {
    const view = editor("One\n\nTwo\n\nThree")
    const { onBlocksMoved } = platform({
      appendToPage: async () => {
        view.dispatch(view.state.tr.insertText("Edited ", 1))
      }
    })
    await moveBlocksTo(view, [view.state.doc.child(0), view.state.doc.child(1)], page)
    expect(markdownOf(view)).toBe("Edited One\n\nThree")
    expect(onBlocksMoved).toHaveBeenCalledWith(expect.objectContaining({ keptOriginals: true }))
  })

  it("moves a block once when dropped twice", async () => {
    const view = editor("One\n\nTwo")
    const appendToPage = vi.fn(async () => undefined)
    platform({ appendToPage })
    const block = view.state.doc.child(0)
    const results = await Promise.all([moveBlocksTo(view, [block], page), moveBlocksTo(view, [block], page)])
    expect(results).toEqual([true, false])
    expect(appendToPage).toHaveBeenCalledTimes(1)
  })

  it("creates a database item", async () => {
    const view = editor("Buy milk\n\nTwo")
    const createDatabaseRecord = vi.fn(async () => ({ path: "Tasks/Buy milk.md" }))
    const { onBlocksMoved } = platform({ createDatabaseRecord })
    await moveBlocksTo(view, [view.state.doc.child(0)], { kind: "database", path: "Tasks", title: "Tasks" })
    expect(createDatabaseRecord).toHaveBeenCalledWith({
      databasePath: "Tasks", name: "Buy milk", markdownBody: "", sourcePath: "Source.md"
    })
    expect(onBlocksMoved).toHaveBeenCalledWith(expect.objectContaining({ path: "Tasks/Buy milk.md", created: true }))
    expect(markdownOf(view)).toBe("Two")
  })
})

describe("destinations", () => {
  const documents: MigratedEditorDocument[] = [
    { path: "A.md", nodePath: "A.md", title: "A", kind: "page" },
    { path: "Tasks/Tasks.db.md", nodePath: "Tasks", title: "Tasks", kind: "database" },
    { path: "Z.md", nodePath: "Z.md", title: "Z", kind: "page" }
  ]

  it("offers recent items first and never the current page", () => {
    expect(blockMoveDestinations(documents, "A.md", "", ["Z.md"]).map((item) => item.title)).toEqual(["Z", "Tasks"])
    expect(blockMoveDestinations(documents, "A.md", "tas", []).map((item) => item.title)).toEqual(["Tasks"])
  })

  it("appends to pages and makes new items in databases", () => {
    expect(documents.map(blockMoveTarget)).toEqual([
      { kind: "page", path: "A.md", title: "A" },
      { kind: "database", path: "Tasks", title: "Tasks" },
      { kind: "page", path: "Z.md", title: "Z" }
    ])
  })
})

describe("blockDropTargetAt", () => {
  function table() {
    const frame = document.body.appendChild(document.createElement("div"))
    const row = frame.appendChild(document.createElement("div"))
    const cell = row.appendChild(document.createElement("span"))
    const mark = (element: HTMLElement, props: Record<string, string>) =>
      Object.entries(props).forEach(([name, value]) => element.setAttribute(name, value))
    mark(frame, blockDropTargetProps("database", "Tasks", "Tasks"))
    mark(row, blockDropTargetProps("record", "Tasks/One.md", "One"))
    row.getBoundingClientRect = () => ({ top: 100, height: 40 }) as DOMRect
    return { frame, cell }
  }

  it("moves into the middle of a row and creates an item at its edges", () => {
    const { frame, cell } = table()
    const middle = blockDropTargetAt(cell, 120, "Source.md")!
    expect(middle.target).toEqual({ kind: "page", path: "Tasks/One.md", title: "One" })
    expect(blockDropHint(middle)).toBe("Move to One")
    expect(blockDropTargetAt(cell, 102, "Source.md")).toMatchObject({ edge: "top", target: { kind: "database", path: "Tasks" } })
    const below = blockDropTargetAt(cell, 138, "Source.md")!
    expect(below.edge).toBe("bottom")
    expect(blockDropHint(below)).toBe("New item in Tasks")
    expect(blockDropTargetAt(frame, 500, "Source.md")).toMatchObject({ edge: null, target: { kind: "database" } })
  })

  it("ignores the current page and ordinary elements", () => {
    const { cell } = table()
    expect(blockDropTargetAt(cell, 120, "Tasks/One.md")).toBeNull()
    expect(blockDropTargetAt(document.body, 0, "Source.md")).toBeNull()
  })
})
