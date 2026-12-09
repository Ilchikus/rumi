import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { describe, expect, it, vi } from "vitest"
import { parseMarkdown } from "../markdown"
import { schema } from "../schema"
import {
  AREA_SELECT_SCROLL_ZONE,
  areaSelectionBounds,
  areaSelectionScrollVelocity,
  areaSelectionUpdate,
  BLOCK_HOVER_CONTROLS_MEDIA_QUERY,
  BLOCK_HOVER_CONTROLS_WIDTH,
  blockDragHandleKey,
  blockDragHandlePlugin,
  blockHoverControlsEnabled,
  contiguousBlockRange,
  dragLeftWindow,
  withListChildren
} from "./blockDragHandle"
import { EDITOR_ADDRESS_BAR_CONTAINER_CLASS, EDITOR_PAGE_CONTAINER_CLASS } from "../../../layout/EditorPageLayout"
import {
  BLOCK_CONTEXT_MENU_INTENT_META,
  blockHandleSelectionMode,
  blockSelectionForHandleContextMenu,
  blockContextMenuPosition,
  matchingBlockTypeOptions,
  shouldDeleteBlockFromMenu,
  shouldFocusBlockMenuSearchSynchronously,
  shouldRouteBlockSelectionTypingToSearch,
  shouldShowBlockMenuActionsForQuery,
  shouldToggleBlockContextMenuFromMenu
} from "./blockContextMenuModel"
import { createBlockTypeChangeTransaction } from "./blockTypeConversion"
import { BLOCK_TYPE_OPTIONS } from "./blockTypePresentation"
import {
  inactiveBlockSelectionKey,
  inactiveBlockSelectionPlugin,
  transactionLeavesEditorInactive
} from "../inactiveBlockSelection"
import {
  createDeleteSelectedBlocksTransaction,
  deleteSelectedBlocks,
  multiBlockSelectionKey,
  multiBlockSelectionPlugin,
  selectAllBlocksInStages
} from "./multiBlockSelection"
import { StructuralCaretSelection } from "../structuralCaretSelection"

function selectedBlocks(state: EditorState): number[] {
  return multiBlockSelectionKey.getState(state)?.selectedBlocks ?? []
}

describe("selected-block handle menu trigger", () => {
  it("lets the primary modifier remove a block that is already selected", () => {
    expect(blockHandleSelectionMode([5, 10], 5, {
      shiftKey: false,
      metaKey: true,
      ctrlKey: false
    })).toBe("toggle")
    expect(blockHandleSelectionMode([5, 10], 5, {
      shiftKey: false,
      metaKey: false,
      ctrlKey: false
    })).toBe("preserve")
    expect(blockHandleSelectionMode([5], 10, {
      shiftKey: true,
      metaKey: false,
      ctrlKey: false
    })).toBe("shift")
  })

  it("keeps the marquee anchor attached to its document position while scrolling", () => {
    expect(areaSelectionBounds(
      { x: 200, y: 300, scrollLeft: 0, scrollTop: 0 },
      { x: 500, y: 700 },
      { left: 0, top: 200 }
    )).toEqual({
      left: 200,
      top: 100,
      width: 300,
      height: 600
    })
  })

  it("auto-scrolls proportionally inside the viewport's 100px edge zones", () => {
    expect(AREA_SELECT_SCROLL_ZONE).toBe(100)
    expect(areaSelectionScrollVelocity(50, 0, 1000)).toBe(-12)
    expect(areaSelectionScrollVelocity(500, 0, 1000)).toBe(0)
    expect(areaSelectionScrollVelocity(950, 0, 1000)).toBe(12)
    expect(areaSelectionScrollVelocity(1100, 0, 1000)).toBe(24)
  })

  it("toggles a primary-modifier marquee against existing selected areas", () => {
    expect(areaSelectionUpdate([0, 10], [20, 30], true, 10)).toEqual({
      selectedBlocks: [0, 10, 20, 30],
      anchorBlock: 20
    })
    expect(areaSelectionUpdate([0, 10, 20], [10, 30], true, 10)).toEqual({
      selectedBlocks: [0, 20, 30],
      anchorBlock: 30
    })
    expect(areaSelectionUpdate([0, 10], [], true, 10)).toEqual({
      selectedBlocks: [0, 10],
      anchorBlock: 10
    })
    expect(areaSelectionUpdate([0, 10], [20, 30], false, 10)).toEqual({
      selectedBlocks: [20, 30],
      anchorBlock: 20
    })
  })

  it("preserves selection when the context-clicked handle belongs to it", () => {
    expect(blockSelectionForHandleContextMenu([0, 5, 10], 5)).toEqual([0, 5, 10])
  })

  it("resets selection when the context-clicked handle is outside it", () => {
    expect(blockSelectionForHandleContextMenu([0, 5, 10], 15)).toEqual([15])
    expect(blockSelectionForHandleContextMenu([10], 15)).toEqual([15])
    expect(blockSelectionForHandleContextMenu([], 15)).toEqual([15])
  })

  it("does not retoggle during the Cmd+/ event that opened the menu", () => {
    const commandSlash = { key: "/", metaKey: true, ctrlKey: false }

    expect(shouldToggleBlockContextMenuFromMenu(
      true,
      false,
      commandSlash
    )).toBe(false)
    expect(shouldToggleBlockContextMenuFromMenu(
      true,
      true,
      commandSlash
    )).toBe(true)
    expect(shouldToggleBlockContextMenuFromMenu(
      false,
      true,
      commandSlash
    )).toBe(false)
    expect(shouldToggleBlockContextMenuFromMenu(
      true,
      true,
      { key: "a", metaKey: true, ctrlKey: false }
    )).toBe(false)
  })

  it("tracks explicit close and toggle intents as separate menu requests", () => {
    const doc = parseMarkdown("One\n", schema)
    const plugin = blockDragHandlePlugin(schema)
    let state = EditorState.create({ doc, plugins: [plugin] })

    state = state.apply(
      state.tr.setMeta(BLOCK_CONTEXT_MENU_INTENT_META, "close")
    )
    expect(blockDragHandleKey.getState(state)).toEqual({
      contextMenuIntent: "close",
      contextMenuIntentRevision: 1
    })

    state = state.apply(
      state.tr.setMeta(BLOCK_CONTEXT_MENU_INTENT_META, "toggle")
    )
    expect(blockDragHandleKey.getState(state)).toEqual({
      contextMenuIntent: "toggle",
      contextMenuIntentRevision: 2
    })
  })

  it("stops edge auto-scroll only when a drag leaves the window", () => {
    const viewport = { width: 1200, height: 800 }
    expect(dragLeftWindow({ relatedTarget: null, clientX: 600, clientY: 0 }, viewport)).toBe(true)
    expect(dragLeftWindow({ relatedTarget: null, clientX: 600, clientY: 800 }, viewport)).toBe(true)
    expect(dragLeftWindow({ relatedTarget: null, clientX: -4, clientY: 300 }, viewport)).toBe(true)
    // Leaving one element for another, or an element reported without a related
    // target (Safari) while the pointer is still inside, keeps scrolling.
    expect(dragLeftWindow({ relatedTarget: {} as EventTarget, clientX: 600, clientY: 0 }, viewport)).toBe(false)
    expect(dragLeftWindow({ relatedTarget: null, clientX: 600, clientY: 20 }, viewport)).toBe(false)
  })

  it("keeps the hover controls inside the page gutter and turns them off below sm", () => {
    for (const container of [EDITOR_PAGE_CONTAINER_CLASS, EDITOR_ADDRESS_BAR_CONTAINER_CLASS]) {
      // One gutter from sm upwards: a wider breakpoint must not shrink it again.
      expect(container.match(/\b(?:md|lg|xl|2xl):px-/g)).toBeNull()
      const gutter = Number(/\bsm:px-(\d+)\b/.exec(container)?.[1]) * 4
      expect(gutter - BLOCK_HOVER_CONTROLS_WIDTH).toBeGreaterThanOrEqual(12)
    }

    expect(BLOCK_HOVER_CONTROLS_MEDIA_QUERY).toBe("(min-width: 640px)")
    const queries: string[] = []
    const matchMedia = (matches: boolean) => (query: string) => {
      queries.push(query)
      return { matches }
    }
    expect(blockHoverControlsEnabled(matchMedia(true))).toBe(true)
    expect(blockHoverControlsEnabled(matchMedia(false))).toBe(false)
    expect(queries).toEqual([BLOCK_HOVER_CONTROLS_MEDIA_QUERY, BLOCK_HOVER_CONTROLS_MEDIA_QUERY])
  })

  it("keeps an 8px gap between the selected-block menu and editor content", () => {
    expect(blockContextMenuPosition(
      { kind: "selection", contentStart: 420, top: 100 },
      { width: 220, height: 300 },
      { width: 1200, height: 900 }
    )).toEqual({ left: 192, top: 98 })
    expect(blockContextMenuPosition(
      { kind: "selection", contentStart: 420, top: 850 },
      { width: 220, height: 300 },
      { width: 1200, height: 900 }
    )).toEqual({ left: 192, top: 592 })
    expect(blockContextMenuPosition(
      { kind: "selection", contentStart: 180, top: 700 },
      { width: 220, height: 300 },
      { width: 200, height: 240 }
    )).toEqual({ left: 8, top: 8 })
  })

  it("keeps selected-block deletion available while the empty search is focused", () => {
    expect(shouldDeleteBlockFromMenu(true, true, "", "Backspace")).toBe(true)
    expect(shouldDeleteBlockFromMenu(true, true, "list", "Backspace")).toBe(false)
    expect(shouldDeleteBlockFromMenu(false, true, "", "Backspace")).toBe(false)
    expect(shouldDeleteBlockFromMenu(true, true, "", "Delete")).toBe(true)
  })

  it("clears block selection and places the cursor at the converted block's end", () => {
    const doc = parseMarkdown("One\n\nTwo\n\nThree\n", schema)
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, doc.child(0).nodeSize + 1),
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    selectAllBlocksInStages(state, (transaction) => { state = state.apply(transaction) })

    const blockPos = selectedBlocks(state)[0]!
    const bulletOption = BLOCK_TYPE_OPTIONS.find(
      option => option.type === "bullet_item"
    )!
    const transaction = createBlockTypeChangeTransaction(
      state,
      [blockPos],
      bulletOption
    )
    expect(transaction).not.toBeNull()
    state = state.apply(transaction!)

    expect(selectedBlocks(state)).toEqual([])
    expect(state.selection).toBeInstanceOf(TextSelection)
    expect(state.selection.$from.parent.type).toBe(schema.nodes.bullet_item)
    expect(state.selection.$from.parentOffset).toBe("Two".length)
  })

  it("converts every selected block and leaves the cursor in the last one", () => {
    const doc = parseMarkdown("One\n\nTwo\n\nThree\n", schema)
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 1),
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    selectAllBlocksInStages(state, (transaction) => {
      state = state.apply(transaction)
    })
    selectAllBlocksInStages(state, (transaction) => {
      state = state.apply(transaction)
    })

    const bulletOption = BLOCK_TYPE_OPTIONS.find(
      option => option.type === "bullet_item"
    )!
    const transaction = createBlockTypeChangeTransaction(
      state,
      selectedBlocks(state),
      bulletOption
    )
    expect(transaction).not.toBeNull()
    state = state.apply(transaction!)

    expect(Array.from(
      { length: state.doc.childCount },
      (_, index) => state.doc.child(index).type
    )).toEqual([
      schema.nodes.bullet_item,
      schema.nodes.bullet_item,
      schema.nodes.bullet_item
    ])
    expect(selectedBlocks(state)).toEqual([])
    expect(state.selection.$from.parent.textContent).toBe("Three")
    expect(state.selection.$from.parentOffset).toBe("Three".length)
  })

  it.each([
    ["bullet_item", ["bullet_item", "bullet_item", "bullet_item"]],
    ["numbered_item", ["numbered_item", "numbered_item", "numbered_item"]],
    ["task_item", ["task_item", "task_item", "task_item"]]
  ])("turns each visible line in one paragraph into a separate %s", (type, expectedTypes) => {
    const doc = parseMarkdown(
      "**First**\nSecond with [link](https://example.com)\nThird\n",
      schema
    )
    const state = EditorState.create({
      doc,
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    const option = BLOCK_TYPE_OPTIONS.find(candidate => candidate.type === type)!
    const transaction = createBlockTypeChangeTransaction(state, [0], option)

    expect(transaction).not.toBeNull()
    expect(Array.from(
      { length: transaction!.doc.childCount },
      (_, index) => transaction!.doc.child(index).type.name
    )).toEqual(expectedTypes)
    expect(transaction!.doc.child(0).firstChild?.marks.map(mark => mark.type.name)).toContain("bold")
    expect(transaction!.doc.child(1).content.content.some(node =>
      node.marks.some(mark => mark.type.name === "link")
    )).toBe(true)
    expect(transaction!.selection.$from.parent).toBe(transaction!.doc.lastChild)
    expect(transaction!.selection.$from.parentOffset).toBe("Third".length)
  })

  it.each(["bullet_item", "numbered_item", "task_item"])(
    "turns each single-column table row into a separate %s without flattening cell breaks",
    (type) => {
      const bold = schema.marks.bold!.create()
      const header = schema.nodes.table_header!.create(null, schema.text("Header"))
      const multilineCell = schema.nodes.table_cell!.create(null, [
        schema.text("First line"),
        schema.nodes.soft_break!.create(),
        schema.text("Second line", [bold])
      ])
      const lastCell = schema.nodes.table_cell!.create(null, schema.text("Last"))
      const table = schema.nodes.table!.create(null, [
        schema.nodes.table_row!.create(null, [header]),
        schema.nodes.table_row!.create(null, [multilineCell]),
        schema.nodes.table_row!.create(null, [lastCell])
      ])
      const doc = schema.nodes.doc!.create(null, [table])
      const state = EditorState.create({
        doc,
        plugins: [multiBlockSelectionPlugin(schema)]
      })
      const option = BLOCK_TYPE_OPTIONS.find(candidate => candidate.type === type)!
      const transaction = createBlockTypeChangeTransaction(state, [0], option)

      expect(transaction).not.toBeNull()
      expect(transaction!.doc.childCount).toBe(3)
      expect(Array.from(
        { length: transaction!.doc.childCount },
        (_, index) => transaction!.doc.child(index).type.name
      )).toEqual([type, type, type])
      expect(transaction!.doc.child(0).textContent).toBe("Header")
      expect(transaction!.doc.child(1).content.content.map(node => node.type.name)).toEqual([
        "text",
        "soft_break",
        "text"
      ])
      expect(transaction!.doc.child(1).lastChild?.marks).toContainEqual(bold)
      expect(transaction!.doc.child(2).textContent).toBe("Last")
    }
  )

  it("does not treat a spanning table cell as a single-column table", () => {
    const spanningHeader = schema.nodes.table_header!.create(
      { colspan: 2 },
      schema.text("Header")
    )
    const spanningCell = schema.nodes.table_cell!.create(
      { colspan: 2 },
      schema.text("Value")
    )
    const table = schema.nodes.table!.create(null, [
      schema.nodes.table_row!.create(null, [spanningHeader]),
      schema.nodes.table_row!.create(null, [spanningCell])
    ])
    const doc = schema.nodes.doc!.create(null, [table])
    const state = EditorState.create({
      doc,
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    const option = BLOCK_TYPE_OPTIONS.find(candidate => candidate.type === "bullet_item")!
    const transaction = createBlockTypeChangeTransaction(state, [0], option)

    expect(transaction).not.toBeNull()
    expect(transaction!.doc.childCount).toBe(1)
    expect(transaction!.doc.firstChild?.type).toBe(schema.nodes.bullet_item)
    expect(transaction!.doc.firstChild?.textContent).toBe("HeaderValue")
  })

  it("fully removes selected blocks without refocusing or requesting viewport movement", () => {
    const doc = parseMarkdown("One\n\nTwo\n\nThree\n", schema)
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, doc.child(0).nodeSize + 1),
      plugins: [inactiveBlockSelectionPlugin(), multiBlockSelectionPlugin(schema)]
    })
    selectAllBlocksInStages(state, (transaction) => { state = state.apply(transaction) })

    let dispatched: Transaction | null = null
    const focus = vi.fn()
    const view = {
      get state() {
        return state
      },
      dispatch(transaction: Transaction) {
        dispatched = transaction
        state = state.apply(transaction)
      },
      focus
    } as unknown as EditorView

    deleteSelectedBlocks(view)

    expect(Array.from(
      { length: state.doc.childCount },
      (_, index) => state.doc.child(index).textContent
    )).toEqual(["One", "Three"])
    expect(selectedBlocks(state)).toEqual([])
    expect(inactiveBlockSelectionKey.getState(state)).toBe(true)
    expect(transactionLeavesEditorInactive(dispatched!)).toBe(true)
    expect(dispatched!.scrolledIntoView).toBe(false)
    expect(focus).not.toHaveBeenCalled()
  })

  it.each([
    ["database_embed", { source: "Projects" }],
    ["horizontal_rule", null]
  ])(
    "fully removes a selected blank paragraph after %s and deactivates its structural caret",
    (typeName, attrs) => {
      const boundary = schema.nodes[typeName]!.create(attrs)
      const empty = schema.nodes.paragraph!.create()
      const doc = schema.nodes.doc!.create(null, [boundary, empty])
      const emptyPos = boundary.nodeSize
      let state = EditorState.create({
        doc,
        selection: NodeSelection.create(doc, emptyPos),
        plugins: [
          inactiveBlockSelectionPlugin(),
          multiBlockSelectionPlugin(schema)
        ]
      })
      state = state.apply(state.tr.setMeta(multiBlockSelectionKey, {
        selectedBlocks: [emptyPos],
        anchorBlock: emptyPos
      }))

      const transaction = createDeleteSelectedBlocksTransaction(state)
      expect(transaction).not.toBeNull()
      expect(transactionLeavesEditorInactive(transaction!)).toBe(true)
      expect(transaction!.scrolledIntoView).toBe(false)
      state = state.apply(transaction!)

      expect(state.doc.childCount).toBe(1)
      expect(state.doc.firstChild).toBe(boundary)
      expect(selectedBlocks(state)).toEqual([])
      expect(inactiveBlockSelectionKey.getState(state)).toBe(true)
      expect(state.selection).toBeInstanceOf(StructuralCaretSelection)
      expect((state.selection as StructuralCaretSelection).side).toBe("after")
      expect(state.selection.from).toBe(boundary.nodeSize)
    }
  )

  it("fully removes a selected blank paragraph after a file embed and deactivates the editor", () => {
    const boundary = schema.nodes.file_embed!.create({ src: "spec.pdf" })
    const empty = schema.nodes.paragraph!.create()
    const doc = schema.nodes.doc!.create(null, [boundary, empty])
    const emptyPos = boundary.nodeSize
    let state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, emptyPos),
      plugins: [inactiveBlockSelectionPlugin(), multiBlockSelectionPlugin(schema)]
    })
    state = state.apply(state.tr.setMeta(multiBlockSelectionKey, {
      selectedBlocks: [emptyPos],
      anchorBlock: emptyPos
    }))

    const transaction = createDeleteSelectedBlocksTransaction(state)
    expect(transaction).not.toBeNull()
    expect(transactionLeavesEditorInactive(transaction!)).toBe(true)
    expect(transaction!.scrolledIntoView).toBe(false)
    state = state.apply(transaction!)

    expect(state.doc.childCount).toBe(1)
    expect(state.doc.firstChild).toBe(boundary)
    expect(selectedBlocks(state)).toEqual([])
    expect(inactiveBlockSelectionKey.getState(state)).toBe(true)
    expect(state.selection).toBeInstanceOf(NodeSelection)
  })

  it.each([
    ["database_embed", { source: "Projects" }],
    ["horizontal_rule", null]
  ])(
    "keeps the editor inactive when deletion reveals a following %s",
    (typeName, attrs) => {
      const removed = schema.nodes.paragraph!.create(null, schema.text("Remove"))
      const caretlessNext = schema.nodes[typeName]!.create(attrs)
      const after = schema.nodes.paragraph!.create(null, schema.text("After"))
      const doc = schema.nodes.doc!.create(null, [removed, caretlessNext, after])
      let state = EditorState.create({
        doc,
        selection: NodeSelection.create(doc, 0),
        plugins: [
          inactiveBlockSelectionPlugin(),
          multiBlockSelectionPlugin(schema)
        ]
      })
      state = state.apply(state.tr.setMeta(multiBlockSelectionKey, {
        selectedBlocks: [0],
        anchorBlock: 0
      }))

      const transaction = createDeleteSelectedBlocksTransaction(state)
      expect(transaction).not.toBeNull()
      expect(transactionLeavesEditorInactive(transaction!)).toBe(true)
      expect(transaction!.scrolledIntoView).toBe(false)
      state = state.apply(transaction!)

      expect(state.doc.childCount).toBe(2)
      expect(state.doc.firstChild).toBe(caretlessNext)
      expect(selectedBlocks(state)).toEqual([])
      expect(inactiveBlockSelectionKey.getState(state)).toBe(true)
    }
  )

  it("keeps Mermaid in view mode and the editor inactive when deletion reveals it", () => {
    const removed = schema.nodes.paragraph!.create(null, schema.text("Remove"))
    const mermaid = schema.nodes.mermaid!.create(
      { mode: "view" },
      schema.text("graph TD; A-->B")
    )
    const after = schema.nodes.paragraph!.create(null, schema.text("After"))
    const doc = schema.nodes.doc!.create(null, [removed, mermaid, after])
    let state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, 0),
      plugins: [
        inactiveBlockSelectionPlugin(),
        multiBlockSelectionPlugin(schema)
      ]
    })
    state = state.apply(state.tr.setMeta(multiBlockSelectionKey, {
      selectedBlocks: [0],
      anchorBlock: 0
    }))

    const transaction = createDeleteSelectedBlocksTransaction(state)
    expect(transaction).not.toBeNull()
    expect(transactionLeavesEditorInactive(transaction!)).toBe(true)
    expect(transaction!.scrolledIntoView).toBe(false)
    state = state.apply(transaction!)

    expect(state.doc.firstChild?.type).toBe(schema.nodes.mermaid)
    expect(state.doc.firstChild?.textContent).toBe(mermaid.textContent)
    expect(selectedBlocks(state)).toEqual([])
    expect(inactiveBlockSelectionKey.getState(state)).toBe(true)
    expect(state.doc.firstChild?.attrs.mode).toBe("view")
  })

  it("focuses search immediately for keyboard selection but preserves handle drag timing", () => {
    expect(shouldFocusBlockMenuSearchSynchronously(true, false)).toBe(true)
    expect(shouldFocusBlockMenuSearchSynchronously(true, true)).toBe(false)
    expect(shouldFocusBlockMenuSearchSynchronously(false, false)).toBe(false)
  })

  it("routes immediate printable input to selection-opened search", () => {
    const printable = {
      key: "c",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false
    }

    expect(shouldRouteBlockSelectionTypingToSearch(
      true,
      false,
      printable
    )).toBe(true)
    expect(shouldRouteBlockSelectionTypingToSearch(
      true,
      true,
      printable
    )).toBe(false)
    expect(shouldRouteBlockSelectionTypingToSearch(
      false,
      false,
      printable
    )).toBe(false)
    expect(shouldRouteBlockSelectionTypingToSearch(
      true,
      false,
      { ...printable, key: "Enter" }
    )).toBe(false)
    expect(shouldRouteBlockSelectionTypingToSearch(
      true,
      false,
      { ...printable, metaKey: true }
    )).toBe(false)
    expect(shouldRouteBlockSelectionTypingToSearch(
      true,
      false,
      { ...printable, isComposing: true }
    )).toBe(false)
  })

  it("prioritizes matching block types from the first search character", () => {
    expect(matchingBlockTypeOptions("he").map(option => option.label)).toEqual([
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Checkbox"
    ])
    expect(matchingBlockTypeOptions("text")[0]?.label).toBe("Paragraph")
    expect(matchingBlockTypeOptions("p")[0]?.label).toBe("Paragraph")
    expect(matchingBlockTypeOptions("h2")[0]?.label).toBe("Heading 2")
    expect(matchingBlockTypeOptions("heading 2")[0]?.label).toBe("Heading 2")
    expect(shouldShowBlockMenuActionsForQuery(true, "l", 2)).toBe(false)
    expect(shouldShowBlockMenuActionsForQuery(true, "li", 2)).toBe(false)
    expect(shouldShowBlockMenuActionsForQuery(true, "list", 2)).toBe(false)
    expect(shouldShowBlockMenuActionsForQuery(true, "delete", 0)).toBe(true)
    expect(shouldShowBlockMenuActionsForQuery(false, "l", 2)).toBe(true)
  })

  it.each(["", "Item"])(
    "treats the exact same list type as a no-op without adding a block (%s)",
    (content) => {
      const bullet = schema.nodes.bullet_item!.create(
        { indent: 0 },
        content ? schema.text(content) : null
      )
      const doc = schema.nodes.doc!.create(null, bullet)
      let state = EditorState.create({
        doc,
        plugins: [multiBlockSelectionPlugin(schema)]
      })
      state = state.apply(state.tr.setMeta(multiBlockSelectionKey, {
        selectedBlocks: [0],
        anchorBlock: 0
      }))

      const bulletOption = BLOCK_TYPE_OPTIONS.find(
        option => option.type === "bullet_item"
      )!

      const transaction = createBlockTypeChangeTransaction(
        state,
        [0],
        bulletOption
      )
      expect(transaction).not.toBeNull()
      expect(transaction!.docChanged).toBe(false)
      state = state.apply(transaction!)

      expect(state.doc.childCount).toBe(1)
      expect(state.doc.firstChild).toBe(bullet)
      expect(state.doc.firstChild?.textContent).toBe(content)
      expect(selectedBlocks(state)).toEqual([])
      expect(state.selection.$from.parentOffset).toBe(content.length)
    }
  )

  it.each([
    ["bullet_item", "numbered_item"],
    ["numbered_item", "task_item"],
    ["task_item", "bullet_item"]
  ])("preserves indentation when changing %s to %s", (sourceType, targetType) => {
    const sourceAttrs = sourceType === "task_item"
      ? { indent: 2, checked: true }
      : { indent: 2 }
    const source = schema.nodes[sourceType]!.create(sourceAttrs, schema.text("Nested"))
    const doc = schema.nodes.doc!.create(null, source)
    const state = EditorState.create({
      doc,
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    const option = BLOCK_TYPE_OPTIONS.find(candidate => candidate.type === targetType)!

    const transaction = createBlockTypeChangeTransaction(state, [0], option)

    expect(transaction).not.toBeNull()
    expect(transaction!.doc.firstChild?.type.name).toBe(targetType)
    expect(transaction!.doc.firstChild?.attrs.indent).toBe(2)
  })

  it("converts structured block content into a valid text block", () => {
    const quote = schema.nodes.blockquote!.create(
      null,
      schema.nodes.paragraph!.create(null, schema.text("Quoted"))
    )
    const doc = schema.nodes.doc!.create(null, quote)
    const state = EditorState.create({
      doc,
      plugins: [multiBlockSelectionPlugin(schema)]
    })
    const textOption = BLOCK_TYPE_OPTIONS.find(
      option => option.type === "paragraph"
    )!

    const transaction = createBlockTypeChangeTransaction(
      state,
      [0],
      textOption
    )
    expect(transaction).not.toBeNull()
    expect(() => transaction!.doc.check()).not.toThrow()
    expect(transaction!.doc.firstChild?.type).toBe(schema.nodes.paragraph)
    expect(transaction!.doc.firstChild?.textContent).toBe("Quoted")
  })
})

describe("dragging list items with their children", () => {
  const doc = parseMarkdown([
    "- parent",
    "    - child",
    "        1. grandchild",
    "    - [ ] task child",
    "- sibling",
    "    - sibling child",
    "",
    "",
    "    - after a blank line",
    ""
  ].join("\n"), schema)
  const positions: number[] = []
  doc.forEach((_node, offset) => positions.push(offset))
  const text = (found: number[]) => found.map((pos) => doc.nodeAt(pos)?.textContent || "(empty)")

  it("adds the deeper list items that follow each dragged item", () => {
    expect(text(withListChildren(doc, [positions[0]!])))
      .toEqual(["parent", "child", "grandchild", "task child"])
    expect(text(withListChildren(doc, [positions[1]!]))).toEqual(["child", "grandchild"])
    expect(text(withListChildren(doc, [positions[2]!]))).toEqual(["grandchild"])
  })

  it("stops at an item of the same indent or at any other block", () => {
    expect(text(withListChildren(doc, [positions[4]!]))).toEqual(["sibling", "sibling child"])
    expect(text(withListChildren(doc, [positions[3]!, positions[4]!])))
      .toEqual(["task child", "sibling", "sibling child"])
  })

  it("finds the span of consecutive blocks only", () => {
    const end = positions[2]! + doc.nodeAt(positions[2]!)!.nodeSize
    expect(contiguousBlockRange(doc, [positions[0]!, positions[1]!, positions[2]!]))
      .toEqual({ from: positions[0], to: end })
    expect(contiguousBlockRange(doc, [positions[0]!, positions[2]!])).toBeNull()
  })
})
