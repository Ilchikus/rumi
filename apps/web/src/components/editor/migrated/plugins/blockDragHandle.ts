// @ts-nocheck -- functionality-first migration from the proven Rumi editor
import { Plugin, PluginKey, NodeSelection, TextSelection } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import { Schema, Node as PmNode } from "prosemirror-model"
import {
  multiBlockSelectionKey,
  selectBlock,
  createDeleteBlocksTransaction,
  deleteSelectedBlocks,
  duplicateSelectedBlocks
} from "./multiBlockSelection"
import { inactiveBlockSelectionKey } from "../inactiveBlockSelection"
import { collapsibleHeadingsKey, findSectionEnd } from "./collapsibleHeadings"
import type { BlockTypeOption } from "./blockTypePresentation"
import { listDropIndent } from "../listDropIndent"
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
  shouldToggleBlockContextMenuFromMenu,
  type BlockContextMenuAnchor,
  type BlockContextMenuIntent
} from "./blockContextMenuModel"
import { createBlockTypeChangeTransaction } from "./blockTypeConversion"
import { blockDropHint, blockDropTargetAt, type BlockDropTarget } from "../blockDropTarget"
import { moveBlocksTo } from "../moveBlocks"
import { migratedEditorPlatform } from "../platform"

interface BlockDragHandleState {
  contextMenuIntent: BlockContextMenuIntent | null
  contextMenuIntentRevision: number
}

export const blockDragHandleKey = new PluginKey<BlockDragHandleState>(
  "blockDragHandle"
)

const GRIP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 256 256" fill="currentColor"><path d="M108,60A16,16,0,1,1,92,44,16,16,0,0,1,108,60Zm56-16a16,16,0,1,0,16,16A16,16,0,0,0,164,44ZM92,112a16,16,0,1,0,16,16A16,16,0,0,0,92,112Zm72,0a16,16,0,1,0,16,16A16,16,0,0,0,164,112ZM92,180a16,16,0,1,0,16,16A16,16,0,0,0,92,180Zm72,0a16,16,0,1,0,16,16A16,16,0,0,0,164,180Z"></path></svg>`
const TRASH_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z"></path></svg>`
const COPY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z"></path></svg>`
const PLUS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z"></path></svg>`

const MOVE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z"></path></svg>`

const HOVER_ZONE = 64
const HANDLE_OFFSET = 28
/** How far the hover controls (add button, then grip) reach left of the editor content. */
export const BLOCK_HOVER_CONTROLS_WIDTH = 52
const ADD_BUTTON_OFFSET = BLOCK_HOVER_CONTROLS_WIDTH
/**
 * Tailwind's `sm` breakpoint. Narrower screens have no room for the hover
 * controls in the page gutter, and touch screens have no hover anyway.
 */
export const BLOCK_HOVER_CONTROLS_MEDIA_QUERY = "(min-width: 640px)"

type MatchMedia = (query: string) => { matches: boolean }

export function blockHoverControlsEnabled(
  matchMedia: MatchMedia | undefined = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia.bind(window)
    : undefined
): boolean {
  return matchMedia ? matchMedia(BLOCK_HOVER_CONTROLS_MEDIA_QUERY).matches : true
}
const AREA_SELECT_DRAG_THRESHOLD = 3
export const AREA_SELECT_SCROLL_ZONE = 100
const AREA_SELECT_MAX_SCROLL_SPEED = 24

export interface AreaSelectionAnchor {
  x: number
  y: number
  scrollLeft: number
  scrollTop: number
}

export function areaSelectionBounds(
  anchor: AreaSelectionAnchor,
  pointer: { x: number; y: number },
  scroll: { left: number; top: number }
) {
  const anchoredX = anchor.x - (scroll.left - anchor.scrollLeft)
  const anchoredY = anchor.y - (scroll.top - anchor.scrollTop)
  return {
    left: Math.min(anchoredX, pointer.x),
    top: Math.min(anchoredY, pointer.y),
    width: Math.abs(pointer.x - anchoredX),
    height: Math.abs(pointer.y - anchoredY)
  }
}

// Pixels per second, independent of display refresh rate.
export function blockDragScrollVelocity(pointerY: number, top: number, bottom: number): number {
  const height = bottom - top
  if (height <= 0 || pointerY < top || pointerY > bottom) return 0
  const distance = Math.min(pointerY - top, bottom - pointerY) / height
  const speed = distance <= 0.05 ? 720 : distance <= 0.10 ? 360 : 0
  return pointerY < (top + bottom) / 2 ? -speed : speed
}

/** Whether a document `dragleave` means the pointer left the window, not just an element. */
export function dragLeftWindow(
  event: { relatedTarget: EventTarget | null; clientX: number; clientY: number },
  viewport: { width: number; height: number }
): boolean {
  if (event.relatedTarget !== null) return false
  return event.clientX <= 0 || event.clientY <= 0 ||
    event.clientX >= viewport.width || event.clientY >= viewport.height
}

export function areaSelectionScrollVelocity(
  pointerY: number,
  viewportTop: number,
  viewportBottom: number,
  zone = AREA_SELECT_SCROLL_ZONE,
  maxSpeed = AREA_SELECT_MAX_SCROLL_SPEED
): number {
  if (pointerY < viewportTop + zone) {
    const intensity = Math.min(1, (viewportTop + zone - pointerY) / zone)
    return -maxSpeed * intensity
  }
  if (pointerY > viewportBottom - zone) {
    const intensity = Math.min(1, (pointerY - (viewportBottom - zone)) / zone)
    return maxSpeed * intensity
  }
  return 0
}

export function areaSelectionUpdate(
  baseSelectedBlocks: readonly number[],
  highlightedBlocks: readonly number[],
  toggle: boolean,
  baseAnchor: number | null
): { selectedBlocks: number[]; anchorBlock: number | null } {
  const base = new Set(baseSelectedBlocks)
  const selected = toggle ? new Set(base) : new Set<number>()

  for (const position of highlightedBlocks) {
    if (toggle && selected.has(position)) selected.delete(position)
    else selected.add(position)
  }

  const selectedBlocks = Array.from(selected).sort((a, b) => a - b)
  const addedBlocks = highlightedBlocks
    .filter((position) => !base.has(position) && selected.has(position))
    .sort((a, b) => a - b)
  const anchorBlock = toggle
    ? addedBlocks[0] ?? (
        baseAnchor !== null && selected.has(baseAnchor)
          ? baseAnchor
          : selectedBlocks.at(-1) ?? null
      )
    : selectedBlocks[0] ?? null

  return { selectedBlocks, anchorBlock }
}

const LIST_ITEM_TYPES = new Set(["bullet_item", "numbered_item", "task_item"])

function isListItemNode(node: PmNode | null | undefined): boolean {
  return Boolean(node && LIST_ITEM_TYPES.has(node.type.name))
}

/**
 * Top-level block positions plus each list item's children: the list items
 * right after it with a deeper indent. Any other block ends the children.
 */
export function withListChildren(doc: PmNode, positions: readonly number[]): number[] {
  const result = new Set(positions)
  for (const pos of positions) {
    const item = doc.nodeAt(pos)
    if (!isListItemNode(item)) continue
    const indent = item.attrs.indent || 0
    let next = pos + item.nodeSize
    let child = doc.nodeAt(next)
    while (isListItemNode(child) && (child.attrs.indent || 0) > indent) {
      result.add(next)
      next += child.nodeSize
      child = doc.nodeAt(next)
    }
  }
  return [...result].sort((a, b) => a - b)
}

/** The span of consecutive top-level blocks at sorted positions, or null when they have gaps. */
export function contiguousBlockRange(doc: PmNode, positions: readonly number[]): { from: number; to: number } | null {
  if (positions.length === 0) return null
  let to = positions[0]
  for (const pos of positions) {
    const node = doc.nodeAt(pos)
    if (pos !== to || !node) return null
    to += node.nodeSize
  }
  return { from: positions[0], to }
}

interface HandledBlock {
  pos: number
  node: PmNode
  depth: number
  isNested: boolean
}

type BlockMenuActionId = "addBefore" | "addAfter" | "duplicate" | "move" | "delete"

const BLOCK_MENU_ACTIONS: Array<{
  id: BlockMenuActionId
  label: string
  icon: string
  shortcut: string
  destructive: boolean
}> = [
  { id: "addBefore", label: "Add before", icon: PLUS_SVG, shortcut: "", destructive: false },
  { id: "addAfter", label: "Add after", icon: PLUS_SVG, shortcut: "", destructive: false },
  { id: "duplicate", label: "Duplicate", icon: COPY_SVG, shortcut: "⌘D", destructive: false },
  { id: "move", label: "Move to…", icon: MOVE_SVG, shortcut: "⇧⌘M", destructive: false },
  { id: "delete", label: "Delete", icon: TRASH_SVG, shortcut: "Del", destructive: true }
]

type FilteredBlockMenuItem =
  | { kind: "action"; action: BlockMenuActionId }
  | { kind: "type"; option: BlockTypeOption }

interface BlockContextMenuSession {
  block: HandledBlock
  openedFromSelection: boolean
  selectionShortcutReady: boolean
}

class BlockDragHandleView {
  private handle: HTMLElement
  private addButton: HTMLElement
  private dropIndicator: HTMLElement
  private headingHighlight: HTMLElement
  private dragGhost: HTMLElement | null = null
  private contextMenu: HTMLElement | null = null
  private contextMenuSession: BlockContextMenuSession | null = null
  private selectionShortcutTimer: ReturnType<typeof setTimeout> | null = null
  private filteredItems: FilteredBlockMenuItem[] = []
  private activeItemIndex: number = 0
  private styleEl: HTMLStyleElement
  private view: EditorView
  private hoveredBlock: HandledBlock | null = null
  private hoveredBlockRect: DOMRect | null = null
  private draggedBlock: HandledBlock | null = null
  private draggedBlockX: number = 0
  private scrollParent: HTMLElement | null = null
  private dragScrollFrame: number | null = null
  private dragScrollPointer: { x: number; y: number } | null = null
  private dragScrollTime: number | null = null

  // RAF throttle for mousemove — process only the latest event per animation frame
  private mouseMoveRafId: number | null = null
  private pendingMouseEvent: MouseEvent | null = null

  // Area selection state
  private selectionRect: HTMLElement | null = null
  private isAreaSelecting: boolean = false
  private areaSelectStart: AreaSelectionAnchor | null = null
  private areaSelectPointer: { x: number; y: number } | null = null
  private areaAutoScrollFrame: number | null = null
  private areaAutoScrollVelocity = 0
  private areaHighlightedBlocks: Set<number> = new Set()
  private areaSelectionToggles: boolean = false
  private areaSelectionBaseBlocks: number[] = []
  private areaSelectionBaseAnchor: number | null = null
  private suppressWrapperClick: boolean = false
  private preserveSelectionThroughHandleClick: boolean = false
  private selectingFromHandle: boolean = false

  // Indent-on-drag state (for list items)
  private targetIndent: number = 0
  private readonly MAX_INDENT = 3 // Max 4 levels (0, 1, 2, 3)
  private readonly INDENT_MARGIN_PX = 24 // 1.5em at 16px = 24px per indent level

  constructor(view: EditorView) {
    this.view = view

    this.styleEl = document.createElement("style")
    this.styleEl.textContent = `
      .ProseMirror .ProseMirror-selectednode {
        outline: none !important;
        background: var(--selection-background);
        border-radius: 4px;
      }
      .block-drag-ghost {
        position: fixed;
        pointer-events: none;
        z-index: 102;
        opacity: 0.5;
        background: hsl(var(--background));
        border-radius: 4px;
        box-shadow: 0 2px 8px rgba(0,0,0,0.15);
        overflow: hidden;
        max-height: 200px;
      }
      .block-context-menu {
        position: fixed;
        z-index: 200;
        background: hsl(var(--background));
        color: hsl(var(--foreground));
        border: 1px solid hsl(var(--border));
        border-radius: 8px;
        padding: 4px;
        min-width: min(220px, calc(100vw - 16px));
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
        overflow-y: auto;
        box-shadow: 0 4px 16px rgba(0,0,0,0.12);
        font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 13px;
      }
      .block-context-menu-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 4px;
        cursor: pointer;
        color: hsl(var(--popover-foreground));
        border: none;
        background: none;
        width: 100%;
        text-align: left;
        font-size: 13px;
        font-family: inherit;
      }
      .block-context-menu-item:hover,
      .block-context-menu-item.active {
        background: hsl(var(--accent));
      }
      .block-context-menu-item.destructive:hover,
      .block-context-menu-item.destructive.active {
        background: hsl(var(--destructive) / 0.1);
        color: hsl(var(--destructive));
      }
      .block-context-menu-item.destructive:hover .item-icon,
      .block-context-menu-item.destructive.active .item-icon,
      .block-context-menu-item.destructive:hover .shortcut,
      .block-context-menu-item.destructive.active .shortcut {
        color: hsl(var(--destructive));
      }
      .block-context-menu-item .item-icon {
        width: 20px;
        text-align: center;
        font-size: 12px;
        font-weight: 600;
        color: hsl(var(--muted-foreground));
        flex-shrink: 0;
      }
      .block-context-menu-item .item-label {
        flex: 1;
      }
      .block-context-menu-item .shortcut {
        color: hsl(var(--muted-foreground));
        font-size: 12px;
        margin-left: auto;
        flex-shrink: 0;
      }
      .block-context-menu-separator {
        height: 1px;
        background: hsl(var(--border));
        margin: 4px 0;
      }
      .block-context-menu-label {
        padding: 4px 8px 2px;
        font-size: 12px;
        font-weight: 600;
        color: hsl(var(--muted-foreground));
      }
      .block-type-search {
        width: 100%;
        border: none;
        outline: none;
        padding: 6px 8px;
        font-size: 13px;
        font-family: inherit;
        background: transparent;
        color: hsl(var(--foreground));
      }
      .block-type-search::placeholder {
        color: hsl(var(--muted-foreground));
      }
      .block-drop-hint {
        position: fixed;
        z-index: 200;
        max-width: 280px;
        padding: 4px 8px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        pointer-events: none;
        background: hsl(var(--popover));
        color: hsl(var(--popover-foreground));
        border: 1px solid hsl(var(--border));
        border-radius: 6px;
        box-shadow: 0 2px 8px rgba(0,0,0,0.12);
        font-size: 12px;
      }
      .area-select-rect {
        position: fixed;
        pointer-events: none;
        z-index: 50;
        background: hsl(var(--primary) / 0.2);
        border: 0;
        border-radius: 4px;
      }
    `
    document.head.appendChild(this.styleEl)

    this.handle = this.createHandle()
    this.addButton = this.createAddButton()
    this.dropIndicator = this.createDropIndicator()
    this.headingHighlight = this.createHeadingHighlight()

    this.scrollParent = this.findScrollParent(this.view.dom)

    const handleParent = this.getEditorWrapper() ?? document.body
    handleParent.appendChild(this.handle)
    handleParent.appendChild(this.addButton)
    document.body.appendChild(this.dropIndicator)
    document.body.appendChild(this.headingHighlight)

    document.addEventListener("mousemove", this.onDocMouseMove)
    document.addEventListener("mousedown", this.onDocMouseDown)
    document.addEventListener("click", this.onDocClick)
    document.addEventListener("keydown", this.onDocKeyDown)

    // Area selection: listen on the full editor canvas, including the wide
    // side gutters and viewport space outside the centered article.
    const surface = this.getAreaSelectionSurface()
    if (surface) {
      surface.addEventListener("mousedown", this.onWrapperMouseDown, true)
      surface.addEventListener("mousemove", this.onWrapperMouseMove)
      surface.addEventListener("click", this.onWrapperClick, true)
    }

    if (this.scrollParent) {
      this.scrollParent.addEventListener("scroll", this.onScroll, { passive: true })
    } else {
      window.addEventListener("scroll", this.onScroll, { passive: true })
    }
  }

  private findScrollParent(el: HTMLElement): HTMLElement | null {
    let node = el.parentElement
    while (node) {
      const overflow = getComputedStyle(node).overflowY
      if (overflow === "auto" || overflow === "scroll") return node
      node = node.parentElement
    }
    return null
  }

  private createHandle(): HTMLElement {
    const el = document.createElement("button")
    el.type = "button"
    el.title = "Select and drag block"
    el.setAttribute("aria-label", "Select and drag block")
    el.style.cssText = `
      position: absolute;
      width: 20px;
      height: 20px;
      padding: 0;
      margin: 0;
      border: none;
      outline: none;
      background: transparent;
      display: none;
      align-items: center;
      justify-content: center;
      cursor: grab;
      border-radius: 4px;
      user-select: none;
      z-index: 100;
      color: hsl(var(--muted-foreground));
      transition: background 150ms;
    `
    el.innerHTML = GRIP_SVG

    el.addEventListener("mouseenter", () => {
      el.style.background = "hsl(var(--accent))"
    })
    el.addEventListener("mouseleave", () => {
      el.style.background = "transparent"
    })
    el.addEventListener("mousedown", this.onHandleMouseDown)
    el.addEventListener("contextmenu", this.onHandleContextMenu)
    el.addEventListener("dragstart", this.onDragStart)
    el.addEventListener("dragend", this.onDragEnd)
    el.draggable = true

    return el
  }

  private createAddButton(): HTMLElement {
    const el = document.createElement("button")
    el.type = "button"
    el.title = "Add block below"
    el.setAttribute("aria-label", "Add block below")
    el.style.cssText = `
      position: absolute;
      width: 20px;
      height: 20px;
      padding: 0;
      margin: 0;
      border: none;
      outline: none;
      background: transparent;
      display: none;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      border-radius: 4px;
      user-select: none;
      z-index: 100;
      color: hsl(var(--muted-foreground));
      transition: background 150ms, color 150ms;
    `
    el.innerHTML = PLUS_SVG

    el.addEventListener("mouseenter", () => {
      el.style.background = "hsl(var(--accent))"
      el.style.color = "hsl(var(--foreground))"
    })
    el.addEventListener("mouseleave", () => {
      el.style.background = "transparent"
      el.style.color = "hsl(var(--muted-foreground))"
    })
    el.addEventListener("mousedown", (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    el.addEventListener("click", this.onAddButtonClick)

    return el
  }

  private createDropIndicator(): HTMLElement {
    const el = document.createElement("div")
    el.style.cssText = `
      position: fixed;
      height: 2px;
      background: hsl(var(--primary));
      border-radius: 1px;
      display: none;
      z-index: 101;
      pointer-events: none;
    `
    return el
  }

  private createHeadingHighlight(): HTMLElement {
    const el = document.createElement("div")
    el.style.cssText = `
      position: fixed;
      background: var(--selection-background);
      border-radius: 4px;
      pointer-events: none;
      z-index: 101;
      display: none;
    `
    return el
  }

  // ── Block detection ──

  private findHandledBlock(resolvedPos: number): HandledBlock | null {
    const { doc } = this.view.state
    const $pos = doc.resolve(resolvedPos)

    // Walk from deepest to shallowest, find first block node
    // This supports nested blocks (e.g., blocks inside toggle/details)
    for (let depth = $pos.depth; depth >= 1; depth--) {
      const node = $pos.node(depth)
      const nodePos = $pos.before(depth)

      // Check if this is a block node (group === "block")
      if (node.type.spec.group === "block") {
        return {
          pos: nodePos,
          node,
          depth,
          isNested: depth > 1
        }
      }
    }
    return null
  }

  private blocksEqual(a: HandledBlock | null, b: HandledBlock | null): boolean {
    if (a === null && b === null) return true
    if (a === null || b === null) return false
    return a.pos === b.pos
  }

  // Find the deepest block node at the given vertical position
  private findBlockByVerticalPosition(clientY: number): HandledBlock | null {
    const doc = this.view.state.doc
    let deepestMatch: HandledBlock | null = null
    let maxDepth = 0

    const checkNode = (node: PmNode, pos: number, depth: number) => {
      try {
        const dom = this.view.nodeDOM(pos)
        if (!dom || !(dom instanceof HTMLElement)) return

        const rect = dom.getBoundingClientRect()
        if (clientY >= rect.top && clientY <= rect.bottom) {
          // This node contains the mouse vertically
          if (node.type.spec.group === "block" && depth >= maxDepth) {
            deepestMatch = {
              pos,
              node,
              depth,
              isNested: depth > 1
            }
            maxDepth = depth
          }

          // Recursively check children
          if (node.content) {
            let childOffset = pos + 1
            node.forEach((child, offset) => {
              checkNode(child, childOffset + offset, depth + 1)
            })
          }
        }
      } catch {
        // Ignore errors accessing DOM
      }
    }

    // Start checking from top-level nodes
    doc.forEach((node, nodeOffset) => {
      checkNode(node, nodeOffset, 1)
    })

    return deepestMatch
  }

  // ── Mouse tracking ──

  private onDocMouseMove = (e: MouseEvent) => {
    // RAF throttle: store latest event and process it on the next animation frame.
    // This reduces getBoundingClientRect / posAtCoords calls from ~200/s to ~60/s.
    this.pendingMouseEvent = e
    if (this.mouseMoveRafId !== null) return
    this.mouseMoveRafId = requestAnimationFrame(() => {
      this.mouseMoveRafId = null
      const ev = this.pendingMouseEvent!
      this.pendingMouseEvent = null
      this.handleMouseMove(ev)
    })
  }

  private handleMouseMove = (e: MouseEvent) => {
    if (this.draggedBlock !== null) return
    if (!blockHoverControlsEnabled()) {
      if (this.hoveredBlock !== null) this.hideHandle()
      return
    }

    // Keep the controls visible while moving between the block, add button, and grip.
    if (this.handle.contains(e.target as Node) || this.addButton.contains(e.target as Node)) {
      return
    }

    const editorRect = this.view.dom.getBoundingClientRect()
    const mx = e.clientX
    const my = e.clientY

    // Calculate the maximum indentation gap (for extending hover zone)
    const maxIndentGap = this.MAX_INDENT * this.INDENT_MARGIN_PX

    if (mx < editorRect.left - HOVER_ZONE || mx > editorRect.right ||
        my < editorRect.top || my > editorRect.bottom) {
      this.hideHandle()
      return
    }

    // If mouse is within editor bounds but might be in an indentation gap,
    // check if we should use vertical-only detection for indented blocks
    if (mx >= editorRect.left && mx < editorRect.left + maxIndentGap) {
      // Potentially in an indentation gap - try posAtCoords first
      const pos = this.view.posAtCoords({ left: mx, top: my })
      if (pos) {
        const block = this.findHandledBlock(pos.pos)
        if (block) {
          if (!this.blocksEqual(block, this.hoveredBlock)) {
            this.hoveredBlock = block
            this.positionHandle()
          }
          return
        }
      }
      // posAtCoords didn't find a block - use vertical detection for indented items
      // Fall through to vertical-only detection below
    } else if (mx >= editorRect.left) {
      // Inside main content area (not in indentation gap)

      // Sticky detection: if we're hovering a block and mouse is still vertically aligned,
      // keep showing the same handle even if moving horizontally toward the handle
      if (this.hoveredBlock !== null && this.hoveredBlockRect) {
        if (my >= this.hoveredBlockRect.top && my <= this.hoveredBlockRect.bottom) {
          return
        }
      }

      const pos = this.view.posAtCoords({ left: mx, top: my })
      if (!pos) { this.hideHandle(); return }
      const block = this.findHandledBlock(pos.pos)
      if (!block) { this.hideHandle(); return }
      if (!this.blocksEqual(block, this.hoveredBlock)) {
        this.hoveredBlock = block
        this.positionHandle()
      }
      return
    }

    // Mouse is in the hover zone left of the editor OR in an indentation gap
    // Use vertical-only detection to find blocks (including nested ones)
    if (this.hoveredBlock !== null && this.hoveredBlockRect) {
      if (my >= this.hoveredBlockRect.top && my <= this.hoveredBlockRect.bottom) return
    }

    // Recursively find which block's vertical range the mouse is in
    // Check nested blocks first (deepest first) to prefer nested over parent
    const foundBlock = this.findBlockByVerticalPosition(my)
    if (foundBlock) {
      if (!this.blocksEqual(foundBlock, this.hoveredBlock)) {
        this.hoveredBlock = foundBlock
        this.positionHandle()
      }
    } else {
      this.hideHandle()
    }
  }

  private onDocMouseDown = (e: MouseEvent) => {
    if (this.contextMenu && !this.contextMenu.contains(e.target as Node) &&
        e.target !== this.handle) {
      this.closeContextMenu()
    }
  }

  private clearBlockSelection() {
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    const hasSelectedBlocks = Boolean(
      pluginState?.selectedBlocks && pluginState.selectedBlocks.length > 0
    )
    if (!hasSelectedBlocks) return

    let tr = this.view.state.tr
    if (this.view.state.selection instanceof NodeSelection) {
      const selection = this.view.state.selection as NodeSelection
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(selection.from + 1)))
    }
    tr = tr.setMeta(multiBlockSelectionKey, {
      selectedBlocks: [],
      anchorBlock: null
    })
    this.view.dispatch(tr)
  }

  private onDocClick = (e: MouseEvent) => {
    if (this.handle.contains(e.target as Node) || this.addButton.contains(e.target as Node)) {
      return
    }
    const target = e.target instanceof Element ? e.target : null
    if (target?.closest("[data-rumi-preserve-block-selection]")) return
    // Don't clear multi-block selection when clicking inside the context menu
    // (e.g. clicking a type-change option must see the full selectedBlocks list)
    if (this.contextMenu && this.contextMenu.contains(e.target as Node)) return
    if (this.preserveSelectionThroughHandleClick) {
      this.preserveSelectionThroughHandleClick = false
      return
    }

    // Clear after the clicked control finishes its own click/change behavior.
    // This keeps interactive NodeView controls (including database checkboxes)
    // working while still resetting block highlight on every outside click.
    this.clearBlockSelection()
  }

  private onDocKeyDown = (e: KeyboardEvent) => {
    const searchInput = this.contextMenu?.querySelector<HTMLInputElement>(
      "input.block-type-search"
    ) ?? null
    if (
      this.contextMenuSession &&
      searchInput &&
      shouldRouteBlockSelectionTypingToSearch(
        this.contextMenuSession.openedFromSelection,
        searchInput === document.activeElement,
        e
      )
    ) {
      e.preventDefault()
      e.stopImmediatePropagation()
      searchInput.focus({ preventScroll: true })
      const from = searchInput.selectionStart ?? searchInput.value.length
      const to = searchInput.selectionEnd ?? from
      searchInput.setRangeText(e.key, from, to, "end")
      searchInput.dispatchEvent(new Event("input", { bubbles: true }))
      return
    }

    // Handle Escape to clear multi-block selection
    if (e.key === "Escape") {
      const pluginState = multiBlockSelectionKey.getState(this.view.state)
      if (pluginState && pluginState.selectedBlocks && pluginState.selectedBlocks.length > 0) {
        const tr = this.view.state.tr.setMeta(multiBlockSelectionKey, {
          selectedBlocks: [],
          anchorBlock: null
        })
        this.view.dispatch(tr)
        this.view.focus()
      }
    }
  }

  private openContextMenuForSelectedBlocks() {
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    const selectedBlocks = pluginState?.selectedBlocks ?? []
    if (selectedBlocks.length === 0) return

    const selectionPos = this.view.state.selection.from
    const blockPos = selectedBlocks.includes(selectionPos)
      ? selectionPos
      : pluginState?.anchorBlock !== null &&
          pluginState?.anchorBlock !== undefined &&
          selectedBlocks.includes(pluginState.anchorBlock)
        ? pluginState.anchorBlock
        : selectedBlocks[0]
    const node = this.view.state.doc.nodeAt(blockPos)
    if (!node) return

    const depth = this.view.state.doc.resolve(blockPos).depth + 1
    const block: HandledBlock = {
      pos: blockPos,
      node,
      depth,
      isNested: depth > 1
    }

    const editorRect = this.view.dom.getBoundingClientRect()
    const blockDom = this.view.nodeDOM(blockPos)
    const blockRect = blockDom instanceof HTMLElement
      ? blockDom.getBoundingClientRect()
      : editorRect

    const contentStart = editorRect.left
    this.showContextMenu(
      {
        kind: "selection",
        contentStart,
        top: blockRect.top
      },
      block
    )
  }

  private onScroll = () => {
    if (this.isAreaSelecting && this.areaSelectPointer) {
      this.renderAreaSelection(this.areaSelectPointer)
    }
    if (this.hoveredBlock !== null && this.draggedBlock === null) {
      // The handle lives in the editor wrapper, so the browser scrolls it with
      // its block. Refresh only viewport visibility and hover geometry here;
      // rewriting fixed coordinates on every scroll frame caused visible lag.
      const dom = this.view.nodeDOM(this.hoveredBlock.pos)
      if (!dom || !(dom instanceof HTMLElement)) {
        this.hideHandle()
      } else {
        const rect = dom.getBoundingClientRect()
        this.hoveredBlockRect = rect
        if (this.scrollParent) {
          const parentRect = this.scrollParent.getBoundingClientRect()
          const visible = !(rect.bottom < parentRect.top || rect.top > parentRect.bottom)
          this.handle.style.display = visible ? "flex" : "none"
          this.addButton.style.display = visible ? "flex" : "none"
        }
      }
    }
    this.closeContextMenu()
  }

  // ── Area Selection ──

  private editorWrapper: HTMLElement | null = null
  private areaSelectionSurface: HTMLElement | null = null

  private getEditorWrapper(): HTMLElement | null {
    if (this.editorWrapper) return this.editorWrapper
    // Find the wrapper element (prosemirror-editor-wrapper)
    let el = this.view.dom.parentElement
    while (el) {
      if (el.classList.contains("prosemirror-editor-wrapper")) {
        this.editorWrapper = el
        return el
      }
      el = el.parentElement
    }
    return this.view.dom.parentElement
  }

  private getAreaSelectionSurface(): HTMLElement | null {
    if (this.areaSelectionSurface) return this.areaSelectionSurface
    const canvas = this.view.dom.closest("[data-rumi-editor-canvas]")
    this.areaSelectionSurface = canvas instanceof HTMLElement ? canvas : this.getEditorWrapper()
    return this.areaSelectionSurface
  }

  private getAreaScrollOffset() {
    return this.scrollParent
      ? { left: this.scrollParent.scrollLeft, top: this.scrollParent.scrollTop }
      : { left: window.scrollX, top: window.scrollY }
  }

  private getAreaSelectionViewport() {
    if (!this.scrollParent) {
      return { top: 0, bottom: window.innerHeight }
    }
    const rect = this.scrollParent.getBoundingClientRect()
    return {
      top: Math.max(0, rect.top),
      bottom: Math.min(window.innerHeight, rect.bottom)
    }
  }

  private isEditorBlockTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false

    // A direct hit on .ProseMirror is blank canvas. Descendants are rendered
    // blocks and keep native ProseMirror text-selection behavior.
    return target !== this.view.dom && this.view.dom.contains(target)
  }

  private isAreaSelectionExcludedTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false
    const element = target instanceof Element ? target : target.parentElement
    return Boolean(element?.closest(
      "[data-rumi-area-selection-exclude], [data-rumi-editor-overlay]"
    ))
  }

  private onWrapperMouseMove = (e: MouseEvent) => {
    // Update cursor based on whether we're outside ProseMirror
    if (this.isAreaSelecting || this.draggedBlock !== null) return

    const surface = this.getAreaSelectionSurface()
    if (!surface) return

    const surfaceRect = surface.getBoundingClientRect()
    const inSurface = e.clientX >= surfaceRect.left && e.clientX <= surfaceRect.right &&
                      e.clientY >= surfaceRect.top && e.clientY <= surfaceRect.bottom

    if (!inSurface) {
      surface.style.cursor = ""
      return
    }

    surface.style.cursor = this.isEditorBlockTarget(e.target) || this.isAreaSelectionExcludedTarget(e.target)
      ? ""
      : "default"
  }

  private onWrapperMouseDown = (e: MouseEvent) => {
    // Only handle left click
    if (e.button !== 0) return

    // Don't interfere with handle interactions
    if (this.handle.contains(e.target as Node) || this.addButton.contains(e.target as Node)) return

    // Don't interfere if context menu is open
    if (this.contextMenu) return

    // Page title, properties, and database controls are inside the full canvas
    // but are not part of block marquee selection.
    if (this.isAreaSelectionExcludedTarget(e.target)) return

    if (this.isEditorBlockTarget(e.target)) {
      // A rendered block keeps native ProseMirror text selection.
      return
    }

    // Blank ProseMirror canvas and the surrounding editor padding are marquee zones.
    // The primary modifier toggles this marquee against the existing selection,
    // matching primary-modifier block-handle clicks.
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    this.areaSelectionToggles = e.metaKey || e.ctrlKey
    this.areaSelectionBaseBlocks = this.areaSelectionToggles
      ? [...(pluginState?.selectedBlocks ?? [])]
      : []
    this.areaSelectionBaseAnchor = this.areaSelectionToggles
      ? pluginState?.anchorBlock ?? null
      : null
    if (!this.areaSelectionToggles) this.clearBlockSelection()

    // Start area selection
    e.preventDefault()
    e.stopPropagation()

    this.isAreaSelecting = true
    const scroll = this.getAreaScrollOffset()
    this.areaSelectStart = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: scroll.left,
      scrollTop: scroll.top
    }
    this.areaSelectPointer = { x: e.clientX, y: e.clientY }
    this.areaHighlightedBlocks.clear()
    this.suppressWrapperClick = false

    // Create selection rectangle
    this.selectionRect = document.createElement("div")
    this.selectionRect.className = "area-select-rect"
    this.selectionRect.style.left = `${e.clientX}px`
    this.selectionRect.style.top = `${e.clientY}px`
    this.selectionRect.style.width = "0"
    this.selectionRect.style.height = "0"
    document.body.appendChild(this.selectionRect)

    // Add mousemove and mouseup listeners
    document.addEventListener("mousemove", this.onAreaSelectMove)
    document.addEventListener("mouseup", this.onAreaSelectEnd)
  }

  private onAreaSelectMove = (e: MouseEvent) => {
    if (!this.isAreaSelecting || !this.areaSelectStart || !this.selectionRect) {
      return
    }

    this.areaSelectPointer = { x: e.clientX, y: e.clientY }
    this.renderAreaSelection(this.areaSelectPointer)
    this.updateAreaAutoScroll(e.clientY)
  }

  private renderAreaSelection(pointer: { x: number; y: number }) {
    if (!this.areaSelectStart || !this.selectionRect) return
    const { left, top, width, height } = areaSelectionBounds(
      this.areaSelectStart,
      pointer,
      this.getAreaScrollOffset()
    )

    if (width >= AREA_SELECT_DRAG_THRESHOLD || height >= AREA_SELECT_DRAG_THRESHOLD) {
      this.suppressWrapperClick = true
    }

    // Update selection rectangle position
    this.selectionRect.style.left = `${left}px`
    this.selectionRect.style.top = `${top}px`
    this.selectionRect.style.width = `${width}px`
    this.selectionRect.style.height = `${height}px`

    // Find blocks that intersect with selection rectangle
    this.updateAreaHighlightedBlocks({ left, top, width, height })
  }

  private updateAreaAutoScroll(pointerY: number) {
    const viewport = this.getAreaSelectionViewport()
    this.areaAutoScrollVelocity = areaSelectionScrollVelocity(
      pointerY,
      viewport.top,
      viewport.bottom
    )
    if (this.areaAutoScrollVelocity === 0) {
      this.stopAreaAutoScroll()
      return
    }
    if (this.areaAutoScrollFrame === null) {
      this.areaAutoScrollFrame = requestAnimationFrame(this.runAreaAutoScroll)
    }
  }

  private runAreaAutoScroll = () => {
    this.areaAutoScrollFrame = null
    if (
      !this.isAreaSelecting ||
      !this.areaSelectPointer ||
      this.areaAutoScrollVelocity === 0
    ) return

    const before = this.getAreaScrollOffset()
    if (this.scrollParent) {
      this.scrollParent.scrollTop += this.areaAutoScrollVelocity
    } else {
      window.scrollTo(window.scrollX, window.scrollY + this.areaAutoScrollVelocity)
    }
    const after = this.getAreaScrollOffset()
    if (after.top === before.top && after.left === before.left) return

    this.renderAreaSelection(this.areaSelectPointer)
    this.areaAutoScrollFrame = requestAnimationFrame(this.runAreaAutoScroll)
  }

  private stopAreaAutoScroll() {
    this.areaAutoScrollVelocity = 0
    if (this.areaAutoScrollFrame !== null) {
      cancelAnimationFrame(this.areaAutoScrollFrame)
      this.areaAutoScrollFrame = null
    }
  }

  private updateAreaHighlightedBlocks(selectRect: { left: number; top: number; width: number; height: number }) {
    // Guard against view being destroyed or in invalid state
    if (!this.view || !this.view.dom || !this.view.state) {
      return
    }

    const { doc } = this.view.state
    const newHighlighted = new Set<number>()

    const selectBottom = selectRect.top + selectRect.height
    const selectRight = selectRect.left + selectRect.width

    try {
      doc.forEach((node, offset) => {
        try {
          const dom = this.view.nodeDOM(offset)
          if (!dom || !(dom instanceof HTMLElement)) return

          const rect = dom.getBoundingClientRect()

          // Check if block intersects with selection rectangle
          const intersects =
            rect.left < selectRight &&
            rect.right > selectRect.left &&
            rect.top < selectBottom &&
            rect.bottom > selectRect.top

          if (intersects) {
            newHighlighted.add(offset)
          }
        } catch {
          // nodeDOM can throw if view is in invalid state
        }
      })
    } catch {
      return
    }

    // Check if selection changed
    const currentPositions = Array.from(this.areaHighlightedBlocks).sort((a, b) => a - b)
    const newPositions = Array.from(newHighlighted).sort((a, b) => a - b)
    const changed = currentPositions.length !== newPositions.length ||
      currentPositions.some((pos, i) => pos !== newPositions[i])

    if (changed) {
      const nextSelection = areaSelectionUpdate(
        this.areaSelectionBaseBlocks,
        newPositions,
        this.areaSelectionToggles,
        this.areaSelectionBaseAnchor
      )
      // Update plugin state to trigger decorations (this makes highlighting survive ProseMirror re-renders)
      const tr = this.view.state.tr.setMeta(multiBlockSelectionKey, nextSelection)
      if (this.areaSelectionToggles) {
        if (
          nextSelection.anchorBlock !== null &&
          this.view.state.doc.nodeAt(nextSelection.anchorBlock)
        ) {
          tr.setSelection(NodeSelection.create(
            this.view.state.doc,
            nextSelection.anchorBlock
          ))
        } else if (this.view.state.selection instanceof NodeSelection) {
          tr.setSelection(TextSelection.near(
            this.view.state.doc.resolve(this.view.state.selection.from + 1)
          ))
        }
      }
      tr.setMeta("multiBlockKeep", true)
      tr.setMeta("areaSelecting", true) // Flag to indicate we're in area selection mode
      this.view.dispatch(tr)
    }

    this.areaHighlightedBlocks = newHighlighted
  }

  private onAreaSelectEnd = (_e: MouseEvent) => {
    // Always clean up listeners first, even if not area selecting
    document.removeEventListener("mousemove", this.onAreaSelectMove)
    document.removeEventListener("mouseup", this.onAreaSelectEnd)
    this.stopAreaAutoScroll()

    if (!this.isAreaSelecting) return

    // Remove selection rectangle
    if (this.selectionRect) {
      this.selectionRect.remove()
      this.selectionRect = null
    }

    // Reset state BEFORE any dispatch to prevent re-entry issues
    this.isAreaSelecting = false
    this.areaSelectStart = null
    this.areaSelectPointer = null
    const hadBlocks = this.areaHighlightedBlocks.size > 0
    const toggledExistingSelection = this.areaSelectionToggles
    this.areaHighlightedBlocks.clear()
    this.areaSelectionToggles = false
    this.areaSelectionBaseBlocks = []
    this.areaSelectionBaseAnchor = null

    // The marquee's mousedown is cancelled, so the browser leaves focus wherever it
    // was. The highlighted blocks need the editor's keyboard: Delete, copy, move.
    if (multiBlockSelectionKey.getState(this.view.state)?.selectedBlocks.length) {
      if (inactiveBlockSelectionKey.getState(this.view.state)) {
        this.view.dispatch(this.view.state.tr
          .setMeta(inactiveBlockSelectionKey, false)
          .setMeta("multiBlockKeep", true)
          .setMeta("addToHistory", false))
      }
      this.view.focus()
    }

    // Guard: only dispatch if view is valid
    try {
      if (
        !hadBlocks &&
        !toggledExistingSelection &&
        this.view &&
        this.view.state &&
        this.view.dom
      ) {
        const tr = this.view.state.tr.setMeta(multiBlockSelectionKey, {
          selectedBlocks: [],
          anchorBlock: null
        })
        this.view.dispatch(tr)
      }
    } catch {
      // View might be in invalid state, ignore
    }

    // A click normally follows mouseup and is intercepted by onWrapperClick. If
    // mouseup happened outside the wrapper, clear the guard on the next task so
    // it cannot swallow a later, unrelated click.
    if (this.suppressWrapperClick) {
      setTimeout(() => { this.suppressWrapperClick = false }, 0)
    }
  }

  private onWrapperClick = (event: MouseEvent) => {
    if (!this.suppressWrapperClick) return
    this.suppressWrapperClick = false
    event.preventDefault()
    event.stopPropagation()
  }

  private positionHandle() {
    if (this.hoveredBlock === null) return
    if (!blockHoverControlsEnabled()) { this.hideHandle(); return }
    const dom = this.view.nodeDOM(this.hoveredBlock.pos)
    if (!dom || !(dom instanceof HTMLElement)) { this.hideHandle(); return }
    if (
      dom.classList.contains("pm-section-collapsed") ||
      getComputedStyle(dom).display === "none"
    ) {
      this.hideHandle()
      return
    }

    const rect = dom.getBoundingClientRect()
    this.hoveredBlockRect = rect

    if (this.scrollParent) {
      const parentRect = this.scrollParent.getBoundingClientRect()
      if (rect.bottom < parentRect.top || rect.top > parentRect.bottom) {
        this.handle.style.display = "none"
        this.addButton.style.display = "none"
        return
      }
    }

    const wrapperRect = this.getEditorWrapper()?.getBoundingClientRect()
    const editorRect = this.view.dom.getBoundingClientRect()
    this.handle.style.display = "flex"
    this.addButton.style.display = "flex"
    // Keep every block handle on one stable gutter axis. Indentation changes
    // the block content, but it must not move the affordance used to grab it.
    this.handle.style.left = `${editorRect.left - (wrapperRect?.left ?? 0) - HANDLE_OFFSET}px`
    this.handle.style.top = `${rect.top - (wrapperRect?.top ?? 0) + 2}px`
    this.addButton.style.left = `${editorRect.left - (wrapperRect?.left ?? 0) - ADD_BUTTON_OFFSET}px`
    this.addButton.style.top = `${rect.top - (wrapperRect?.top ?? 0) + 2}px`
  }

  private hideHandle() {
    this.hoveredBlock = null
    this.hoveredBlockRect = null
    this.handle.style.display = "none"
    this.addButton.style.display = "none"
    this.handle.style.background = "transparent"
    this.addButton.style.background = "transparent"
  }

  // ── Handle click / context menu ──

  private onHandleMouseDown = (e: MouseEvent) => {
    e.stopPropagation()
    // Do NOT call e.preventDefault() here — it would cancel HTML5 drag gestures in Chromium.
    // Instead, use setTimeout to return focus to the editor after the browser's default
    // focus-to-button action completes (so Delete/Backspace still work after handle click).
    if (this.hoveredBlock === null) return

    if (e.button === 0) {
      this.closeContextMenu()
      this.preserveSelectionThroughHandleClick = true
      document.removeEventListener("mouseup", this.onHandleSelectionMouseUp)
      document.addEventListener("mouseup", this.onHandleSelectionMouseUp, { once: true })

      const block = this.hoveredBlock

      this.selectingFromHandle = true
      try {
        // All blocks support multi-block selection
        const pluginState = multiBlockSelectionKey.getState(this.view.state)
        const mode = blockHandleSelectionMode(
          pluginState?.selectedBlocks ?? [],
          block.pos,
          e
        )
        if (mode !== "preserve") selectBlock(this.view, block.pos, mode)
      } finally {
        this.selectingFromHandle = false
      }
    }
  }

  private onHandleSelectionMouseUp = () => {
    const searchInput = this.contextMenu?.querySelector<HTMLInputElement>(
      "input.block-type-search"
    )
    if (this.contextMenuSession?.openedFromSelection && searchInput) {
      searchInput.focus({ preventScroll: true })
    } else {
      this.view.focus()
    }

    setTimeout(() => {
      this.preserveSelectionThroughHandleClick = false
    }, 0)
  }

  private onHandleContextMenu = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (this.hoveredBlock === null) return

    const selectedBlocks =
      multiBlockSelectionKey.getState(this.view.state)?.selectedBlocks ?? []
    const nextSelectedBlocks = blockSelectionForHandleContextMenu(
      selectedBlocks,
      this.hoveredBlock.pos
    )
    const selectionChanged =
      nextSelectedBlocks.length !== selectedBlocks.length ||
      nextSelectedBlocks.some((pos, index) => pos !== selectedBlocks[index])
    if (selectionChanged) {
      this.selectOnlyBlock(this.hoveredBlock.pos)
    }

    this.showContextMenu(
      { kind: "pointer", x: e.clientX, y: e.clientY },
      this.hoveredBlock
    )
  }

  private selectOnlyBlock(blockPos: number) {
    const node = this.view.state.doc.nodeAt(blockPos)
    if (!node) return

    const tr = this.view.state.tr
      .setSelection(NodeSelection.create(this.view.state.doc, blockPos))
      .setMeta(multiBlockSelectionKey, {
        selectedBlocks: [blockPos],
        anchorBlock: blockPos
      })
      .setMeta("multiBlockKeep", true)
    this.view.dispatch(tr)
  }

  private onAddButtonClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (this.hoveredBlock === null) return
    this.addBlockAfter(this.hoveredBlock.pos)
    this.hideHandle()
  }

  // ── Context Menu ──

  private showContextMenu(
    anchor: BlockContextMenuAnchor,
    block: HandledBlock
  ) {
    this.closeContextMenu()
    const openedFromSelection = anchor.kind === "selection"
    const session: BlockContextMenuSession = {
      block,
      openedFromSelection,
      selectionShortcutReady: false
    }
    this.contextMenuSession = session

    const menu = document.createElement("div")
    menu.className = "block-context-menu"

    // Actions list (rebuilt on filter)
    const actionsContainer = document.createElement("div")
    menu.appendChild(actionsContainer)

    // Separator, label, search, types — only for top-level blocks
    const sep = document.createElement("div")
    sep.className = "block-context-menu-separator"

    const label = document.createElement("div")
    label.className = "block-context-menu-label"
    label.textContent = "Change type"

    const input = document.createElement("input")
    input.type = "text"
    input.className = "block-type-search"
    input.placeholder = "Search blocks…"

    const typesContainer = document.createElement("div")

    menu.appendChild(sep)
    menu.appendChild(label)
    menu.appendChild(input)
    menu.appendChild(typesContainer)

    document.body.appendChild(menu)
    this.contextMenu = menu
    if (openedFromSelection) {
      this.selectionShortcutTimer = setTimeout(() => {
        this.selectionShortcutTimer = null
        if (this.contextMenu && this.contextMenuSession === session) {
          session.selectionShortcutReady = true
        }
      }, 0)
    }

    // Build and render items
    this.activeItemIndex = 0
    this.renderMenuItems(actionsContainer, typesContainer, sep, "")

    input.addEventListener("input", () => {
      this.activeItemIndex = 0
      this.renderMenuItems(
        actionsContainer,
        typesContainer,
        sep,
        input.value
      )
    })

    // Position
    const menuRect = menu.getBoundingClientRect()
    const position = blockContextMenuPosition(
      anchor,
      { width: menuRect.width, height: menuRect.height },
      { width: window.innerWidth, height: window.innerHeight }
    )
    menu.style.left = `${position.left}px`
    menu.style.top = `${position.top}px`

    document.addEventListener("keydown", this.onMenuKeyDown)

    // Focus the search input
    if (shouldFocusBlockMenuSearchSynchronously(
      openedFromSelection,
      this.selectingFromHandle
    )) {
      input.focus({ preventScroll: true })
    } else if (!openedFromSelection) {
      requestAnimationFrame(() => input.focus())
    }
  }

  private renderMenuItems(
    actionsContainer: HTMLElement,
    typesContainer: HTMLElement,
    sep: HTMLElement,
    query: string
  ) {
    const session = this.contextMenuSession
    if (!session) return

    actionsContainer.innerHTML = ""
    typesContainer.innerHTML = ""
    this.filteredItems = []

    const matchingTypes = matchingBlockTypeOptions(query)
    const matchingActions = shouldShowBlockMenuActionsForQuery(
      session.openedFromSelection,
      query,
      matchingTypes.length
    )
      ? BLOCK_MENU_ACTIONS.filter(
          action => (!query || action.label.toLowerCase().includes(query)) &&
            (action.id !== "move" || migratedEditorPlatform().requestBlockMove)
        )
      : []
    sep.style.display = matchingActions.length > 0 ? "" : "none"
    if (matchingActions.length > 0) {
      matchingActions.forEach((action) => {
        this.filteredItems.push({ kind: "action", action: action.id })
        const el = this.createMenuItemEl(action.icon, action.label, action.shortcut)
        if (action.destructive) el.classList.add("destructive")
        const itemIdx = this.filteredItems.length - 1
        if (itemIdx === this.activeItemIndex) el.classList.add("active")
        el.addEventListener("click", (e) => {
          e.stopPropagation()
          this.executeAction(action.id, session.block)
          this.closeContextMenu()
        })
        el.addEventListener("mousemove", () => {
          this.activeItemIndex = itemIdx
          if (this.contextMenu) this.updateActiveItems(this.contextMenu)
        })
        actionsContainer.appendChild(el)
      })
    }

    // Block type options
    matchingTypes.forEach((opt) => {
      this.filteredItems.push({ kind: "type", option: opt })
      const el = this.createMenuItemEl(opt.icon, opt.label, "")
      const itemIdx = this.filteredItems.length - 1
      if (itemIdx === this.activeItemIndex) el.classList.add("active")
      el.addEventListener("click", (e) => {
        e.stopPropagation()
        this.changeBlockType(session.block.pos, opt)
        this.closeContextMenu()
      })
      el.addEventListener("mousemove", () => {
        this.activeItemIndex = itemIdx
        if (this.contextMenu) this.updateActiveItems(this.contextMenu)
      })
      typesContainer.appendChild(el)
    })
  }

  private createMenuItemEl(icon: string, label: string, shortcut: string): HTMLElement {
    const el = document.createElement("button")
    el.className = "block-context-menu-item"
    el.innerHTML = `<span class="item-icon">${icon}</span><span class="item-label">${label}</span>${shortcut ? `<span class="shortcut">${shortcut}</span>` : ""}`
    return el
  }

  private updateActiveItems(container: HTMLElement) {
    const items = container.querySelectorAll(".block-context-menu-item")
    let idx = 0
    items.forEach((el) => {
      el.classList.toggle("active", idx === this.activeItemIndex)
      idx++
    })
  }

  private onMenuKeyDown = (e: KeyboardEvent) => {
    const session = this.contextMenuSession
    if (!this.contextMenu || !session) return

    if (shouldToggleBlockContextMenuFromMenu(
      session.openedFromSelection,
      session.selectionShortcutReady,
      e
    )) {
      e.preventDefault()
      this.closeContextMenu()
      return
    }

    if (e.key === "Escape") {
      e.preventDefault()
      this.closeContextMenu()
      return
    }

    if (e.key === "ArrowDown") {
      e.preventDefault()
      this.activeItemIndex = Math.min(this.activeItemIndex + 1, this.filteredItems.length - 1)
      this.updateActiveItems(this.contextMenu)
      return
    }
    if (e.key === "ArrowUp") {
      e.preventDefault()
      this.activeItemIndex = Math.max(this.activeItemIndex - 1, 0)
      this.updateActiveItems(this.contextMenu)
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      e.stopImmediatePropagation()
      const item = this.filteredItems[this.activeItemIndex]
      if (!item) return
      if (item.kind === "action") {
        this.executeAction(item.action, session.block)
        this.closeContextMenu()
      } else {
        // Keep the editor unfocused until this keydown has completely finished.
        // Refocusing it here lets the same Enter reach the flat-list keymap and
        // split the just-converted item into an extra blank list block.
        const blockPos = session.block.pos
        const option = item.option
        this.closeContextMenu()
        this.changeBlockType(blockPos, option, false)
        setTimeout(() => this.view.focus(), 0)
      }
      return
    }

    // Hotkeys
    const searchInput = this.contextMenu.querySelector<HTMLInputElement>("input")
    if (shouldDeleteBlockFromMenu(
      session.openedFromSelection,
      searchInput === document.activeElement,
      searchInput?.value ?? "",
      e.key
    )) {
      e.preventDefault()
      this.executeAction("delete", session.block)
      this.closeContextMenu()
      return
    }
    if (
      e.key === "d" &&
      e.metaKey &&
      (!session.openedFromSelection || session.selectionShortcutReady)
    ) {
      e.preventDefault()
      this.executeAction("duplicate", session.block)
      this.closeContextMenu()
      return
    }
  }

  private closeContextMenu() {
    if (this.selectionShortcutTimer !== null) {
      clearTimeout(this.selectionShortcutTimer)
      this.selectionShortcutTimer = null
    }
    if (this.contextMenu) {
      this.contextMenu.remove()
      this.contextMenu = null
    }
    this.contextMenuSession = null
    document.removeEventListener("keydown", this.onMenuKeyDown)
  }

  // ── Block operations (top-level) ──

  private deleteBlock(blockPos: number) {
    const { state, dispatch } = this.view
    const transaction = createDeleteBlocksTransaction(state, [blockPos])
    if (transaction) dispatch(transaction)
  }

  private duplicateBlock(blockPos: number) {
    const { state, dispatch } = this.view
    const node = state.doc.nodeAt(blockPos)
    if (!node) return

    const insertPos = blockPos + node.nodeSize
    const tr = state.tr.insert(insertPos, node.copy(node.content))
    tr.setSelection(NodeSelection.create(tr.doc, insertPos))
    dispatch(tr)
    this.view.focus()
  }

  private addBlockBefore(blockPos: number) {
    const { state, dispatch } = this.view
    const schema = state.schema
    const newParagraph = schema.nodes.paragraph.create()

    let tr = state.tr.insert(blockPos, newParagraph)
    tr = tr.setSelection(TextSelection.create(tr.doc, blockPos + 1))
    dispatch(tr)
    this.view.focus()
  }

  private addBlockAfter(blockPos: number) {
    const { state, dispatch } = this.view
    const node = state.doc.nodeAt(blockPos)
    if (!node) return

    const schema = state.schema
    const newParagraph = schema.nodes.paragraph.create()
    const insertPos = blockPos + node.nodeSize

    let tr = state.tr.insert(insertPos, newParagraph)
    tr = tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
    dispatch(tr)
    this.view.focus()
  }

  // ── Action dispatch ──

  private executeAction(action: BlockMenuActionId, block: HandledBlock) {
    if (action === "move") {
      const selected = multiBlockSelectionKey.getState(this.view.state)?.selectedBlocks ?? []
      migratedEditorPlatform().requestBlockMove?.(selected.length > 0 ? selected : [block.pos])
      return
    }

    // Delete the explicit selection, including a single selected block, through
    // the shared whole-block deletion and caretless-next-block behavior.
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    if (pluginState && pluginState.selectedBlocks.length > 0 && action === "delete") {
      deleteSelectedBlocks(this.view)
      return
    }

    // Other bulk actions retain their established multi-block behavior.
    if (pluginState && pluginState.selectedBlocks.length > 1) {
      if (action === "duplicate") {
        duplicateSelectedBlocks(this.view)
        return
      }
    }

    switch (action) {
      case "addBefore": this.addBlockBefore(block.pos); break
      case "addAfter": this.addBlockAfter(block.pos); break
      case "duplicate": this.duplicateBlock(block.pos); break
      case "delete": this.deleteBlock(block.pos); break
    }
  }

  private changeBlockType(
    blockPos: number,
    opt: BlockTypeOption,
    focusEditor = true
  ) {
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    const { state, dispatch } = this.view
    const positions = pluginState && pluginState.selectedBlocks.length > 1
      ? pluginState.selectedBlocks
      : [blockPos]
    const transaction = createBlockTypeChangeTransaction(state, positions, opt)
    if (!transaction) return

    dispatch(transaction)
    if (focusEditor) this.view.focus()
  }

  // ── Drag and Drop ──

  private draggedMultiBlocks: number[] | null = null
  private pageDropTarget: BlockDropTarget | null = null
  private pageDropHint: HTMLElement | null = null
  private expandTimer: ReturnType<typeof setTimeout> | null = null

  // Start drag from handle (uses hoveredBlock)
  private onDragStart = (e: DragEvent) => {
    this.closeContextMenu()
    if (this.hoveredBlock === null || !e.dataTransfer) return
    this.startDrag(e, this.hoveredBlock)
  }

  // Start drag from a specific block position (called for direct block drags)
  public startDragFromBlock(e: DragEvent, blockPos: number): boolean {
    const node = this.view.state.doc.nodeAt(blockPos)
    if (!node || !e.dataTransfer) return false

    const $pos = this.view.state.doc.resolve(blockPos)
    const block: HandledBlock = {
      pos: blockPos,
      node,
      depth: $pos.depth,
      isNested: $pos.depth > 1
    }
    this.startDrag(e, block)
    return true
  }

  // Common drag start logic
  private startDrag(e: DragEvent, block: HandledBlock) {
    if (!e.dataTransfer) return

    this.draggedBlock = block
    this.draggedMultiBlocks = null

    // Check if dragging a block that's part of a multi-selection
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    if (pluginState && pluginState.selectedBlocks.length > 1 &&
        pluginState.selectedBlocks.includes(block.pos)) {
      this.draggedMultiBlocks = [...pluginState.selectedBlocks].sort((a, b) => a - b)
    }

    // If dragging a collapsed heading, grab the entire section with it
    if (!this.draggedMultiBlocks) {
      const colState = collapsibleHeadingsKey.getState(this.view.state)
      if (block.node.type.name === "heading" && colState?.collapsed.has(block.pos)) {
        const sectionEnd = findSectionEnd(this.view.state.doc, block.pos, block.node.attrs.level)
        const positions: number[] = []
        let pos = block.pos
        while (pos < sectionEnd) {
          const n = this.view.state.doc.nodeAt(pos)
          if (!n) break
          positions.push(pos)
          pos += n.nodeSize
        }
        if (positions.length > 1) {
          this.draggedMultiBlocks = positions
        }
      }
    }

    // A list item brings its nested items along
    const withChildren = withListChildren(this.view.state.doc, this.draggedMultiBlocks ?? [block.pos])
    if (withChildren.length > 1) this.draggedMultiBlocks = withChildren

    const node = this.view.state.doc.nodeAt(block.pos)
    if (!node) return

    const dom = this.view.nodeDOM(block.pos)
    if (dom && dom instanceof HTMLElement) {
      const rect = dom.getBoundingClientRect()
      this.draggedBlockX = rect.left
      const ghost = dom.cloneNode(true) as HTMLElement
      ghost.className = "block-drag-ghost"
      ghost.style.width = `${rect.width}px`
      ghost.style.left = `${rect.left}px`
      ghost.style.top = `${rect.top}px`

      if (this.draggedMultiBlocks && this.draggedMultiBlocks.length > 1) {
        // Add a badge showing count of blocks being dragged
        const badge = document.createElement("div")
        badge.style.cssText = `position:absolute;top:4px;right:4px;background:hsl(var(--primary));color:hsl(var(--primary-foreground));border-radius:10px;padding:1px 6px;font-size:11px;font-weight:600;`
        badge.textContent = String(this.draggedMultiBlocks.length)
        ghost.style.position = "relative"
        ghost.appendChild(badge)
      }

      document.body.appendChild(ghost)
      this.dragGhost = ghost

      const blank = document.createElement("div")
      blank.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;"
      document.body.appendChild(blank)
      e.dataTransfer.setDragImage(blank, 0, 0)
      requestAnimationFrame(() => blank.remove())
    }

    e.dataTransfer.effectAllowed = "move"
    e.dataTransfer.setData("application/x-block-drag", String(block.pos))
    this.handle.style.cursor = "grabbing"
    this.addButton.style.display = "none"

    document.addEventListener("dragend", this.onDragEnd)
    document.addEventListener("dragover", this.onDragOver)
    document.addEventListener("dragleave", this.onDragLeave)
    document.addEventListener("drop", this.onDrop)
  }

  private onDragOver = (e: DragEvent) => {
    e.preventDefault()
    if (!e.dataTransfer) return
    e.dataTransfer.dropEffect = "move"
    const pageDrop = this.findPageDropTarget(e)
    this.showPageDropTarget(pageDrop, e.clientX, e.clientY)
    if (pageDrop && !this.scrollParent?.contains(pageDrop.element)) {
      // Over the sidebar, only the sidebar itself scrolls.
      this.stopDragScroll()
      return
    }
    this.dragScrollPointer = { x: e.clientX, y: e.clientY }
    if (this.dragScrollFrame === null) this.dragScrollFrame = requestAnimationFrame(this.runDragScroll)

    if (this.dragGhost) {
      const wrapperRect = this.getEditorWrapper()?.getBoundingClientRect()
      const editorRect = this.view.dom.getBoundingClientRect()
      this.dragGhost.style.top = `${e.clientY - 12}px`
      this.dragGhost.style.left = `${this.draggedBlockX}px`
      this.handle.style.display = "flex"
      this.handle.style.top = `${e.clientY - (wrapperRect?.top ?? 0) - 12 + 2}px`
      this.handle.style.left = `${editorRect.left - (wrapperRect?.left ?? 0) - HANDLE_OFFSET}px`
    }

    if (!pageDrop) this.updateDropTarget(e.clientX, e.clientY)
  }

  private draggedPositions(): number[] {
    return this.draggedMultiBlocks ?? (this.draggedBlock ? [this.draggedBlock.pos] : [])
  }

  /** A page or database under the pointer that can take the dragged blocks. */
  private findPageDropTarget(e: DragEvent): BlockDropTarget | null {
    const { api, documentKey } = migratedEditorPlatform()
    if (!api || !this.draggedBlock || this.view.state.doc.resolve(this.draggedBlock.pos).depth !== 0) return null
    const drop = blockDropTargetAt(e.target, e.clientY, documentKey)
    // An embedded database cannot take in itself.
    return drop && this.draggedPositions().some((pos) => this.view.nodeDOM(pos)?.contains(drop.element))
      ? null
      : drop
  }

  private showPageDropTarget(drop: BlockDropTarget | null, clientX: number, clientY: number) {
    const previous = this.pageDropTarget
    this.pageDropTarget = drop
    if (previous?.element !== drop?.element) {
      previous?.element.removeAttribute("data-block-drop-active")
      if (this.expandTimer !== null) clearTimeout(this.expandTimer)
      // Resting on a collapsed sidebar item opens it, to reach what is inside.
      const expand = drop?.element.querySelector<HTMLElement>('button[aria-label="Expand"]:not(:disabled)')
      this.expandTimer = expand ? setTimeout(() => expand.click(), 700) : null
    }
    if (this.dragGhost) this.dragGhost.style.display = drop ? "none" : ""
    if (!drop) {
      this.pageDropHint?.remove()
      this.pageDropHint = null
      return
    }

    this.headingHighlight.style.display = "none"
    this.dropIndicator.style.display = drop.edge ? "block" : "none"
    drop.element.toggleAttribute("data-block-drop-active", drop.edge === null)
    if (drop.edge) {
      const rect = drop.element.getBoundingClientRect()
      const frame = drop.element.closest('[data-block-drop-target="database"]')?.getBoundingClientRect() ?? rect
      this.dropIndicator.style.left = `${Math.max(rect.left, frame.left)}px`
      this.dropIndicator.style.width = `${Math.min(rect.right, frame.right) - Math.max(rect.left, frame.left)}px`
      this.dropIndicator.style.top = `${rect[drop.edge] - 1}px`
    }
    if (!this.pageDropHint) {
      this.pageDropHint = document.createElement("div")
      this.pageDropHint.className = "block-drop-hint"
      document.body.appendChild(this.pageDropHint)
    }
    this.pageDropHint.textContent = blockDropHint(drop)
    this.pageDropHint.style.left = `${clientX + 14}px`
    this.pageDropHint.style.top = `${clientY + 14}px`
  }

  // Leaving the window ends edge auto-scroll: dragover stops arriving, and the
  // last pointer position would otherwise keep scrolling the page.
  private onDragLeave = (e: DragEvent) => {
    if (dragLeftWindow(e, { width: window.innerWidth, height: window.innerHeight })) this.stopDragScroll()
  }

  /** Point the drop indicator at the block gap (and list indent) under the pointer. */
  private updateDropTarget(clientX: number, clientY: number) {
    const target = this.getDropTarget(clientY)
    if (!target) {
      this.dropIndicator.style.display = "none"
      this.headingHighlight.style.display = "none"
      return
    }

    // Calculate target indent based on X position (only for list items)
    this.targetIndent = 0
    if (this.draggedBlock) {
      const nodeType = this.draggedBlock.node.type.name
      const isListItem = nodeType === "bullet_item" || nodeType === "numbered_item" || nodeType === "task_item"

      if (isListItem) {
        const editorRect = this.view.dom.getBoundingClientRect()
        const previousBlock = this.getPreviousListBlockGeometry(target.insertPos)
        this.targetIndent = listDropIndent({
          pointerX: clientX,
          editorLeft: editorRect.left,
          editorWidth: editorRect.width,
          targetBlockLeft: previousBlock?.left ?? editorRect.left,
          targetBlockWidth: previousBlock?.width ?? editorRect.width,
          targetBlockIndent: previousBlock?.indent ?? -1,
          maxIndent: this.MAX_INDENT
        })

        // If same position, only show indicator if indent would change
        if (target.isSamePosition) {
          const currentIndent = this.draggedBlock.node.attrs.indent || 0
          if (this.targetIndent === currentIndent) {
            this.dropIndicator.style.display = "none"
            this.headingHighlight.style.display = "none"
            return
          }
        }
      }
    }

    this.showDropIndicator(target)
  }

  private runDragScroll = (time: number) => {
    this.dragScrollFrame = null
    if (!this.draggedBlock || !this.dragScrollPointer) return
    const viewport = this.getAreaSelectionViewport()
    const velocity = blockDragScrollVelocity(this.dragScrollPointer.y, viewport.top, viewport.bottom)
    const elapsed = this.dragScrollTime === null ? 1 / 60 : Math.min(0.05, (time - this.dragScrollTime) / 1000)
    this.dragScrollTime = time
    if (velocity) {
      const delta = velocity * elapsed
      if (this.scrollParent) this.scrollParent.scrollTop += delta
      else window.scrollBy(0, delta)
      if (!this.pageDropTarget) this.updateDropTarget(this.dragScrollPointer.x, this.dragScrollPointer.y)
    }
    this.dragScrollFrame = requestAnimationFrame(this.runDragScroll)
  }

  private stopDragScroll() {
    if (this.dragScrollFrame !== null) cancelAnimationFrame(this.dragScrollFrame)
    this.dragScrollFrame = null
    this.dragScrollPointer = null
    this.dragScrollTime = null
  }

  private getDropTarget(clientY: number): { insertPos: number; y: number; isSamePosition?: boolean; isHeadingAppend?: boolean; headingPos?: number } | null {
    // First check if we're hovering over a collapsed heading
    const headingTarget = this.getCollapsedHeadingDropTarget(clientY)
    if (headingTarget) return headingTarget

    // Otherwise check for top-level drop targets
    return this.getTopLevelDropTarget(clientY)
  }

  // Check if dragging over a collapsed heading (drop to append after section end)
  private getCollapsedHeadingDropTarget(clientY: number): { insertPos: number; y: number; isHeadingAppend: boolean; headingPos: number } | null {
    const { doc } = this.view.state
    const colState = collapsibleHeadingsKey.getState(this.view.state)
    if (!colState || colState.collapsed.size === 0) return null

    let result: { insertPos: number; y: number; isHeadingAppend: boolean; headingPos: number } | null = null

    doc.forEach((node, offset) => {
      if (result) return
      if (node.type.name !== "heading") return
      if (!colState.collapsed.has(offset)) return

      const dom = this.view.nodeDOM(offset)
      if (!dom || !(dom instanceof HTMLElement)) return
      const rect = dom.getBoundingClientRect()

      if (clientY >= rect.top && clientY <= rect.bottom) {
        const sectionEnd = findSectionEnd(doc, offset, node.attrs.level)
        result = {
          insertPos: sectionEnd,
          y: rect.top + rect.height / 2,
          isHeadingAppend: true,
          headingPos: offset
        }
      }
    })

    return result
  }

  // The block directly above the drop gap defines alignment and the next
  // target-relative indentation threshold.
  private getPreviousListBlockGeometry(insertPos: number): { indent: number; left: number; width: number } | null {
    const doc = this.view.state.doc
    let previous: { indent: number; left: number; width: number } | null = null

    // Find the block that ends at or before insertPos
    doc.forEach((node, offset) => {
      const nodeEnd = offset + node.nodeSize
      if (nodeEnd <= insertPos) {
        const typeName = node.type.name
        if (typeName === "bullet_item" || typeName === "numbered_item" || typeName === "task_item") {
          const dom = this.view.nodeDOM(offset)
          if (dom instanceof HTMLElement) {
            const rect = dom.getBoundingClientRect()
            previous = {
              indent: node.attrs.indent || 0,
              left: rect.left,
              width: rect.width
            }
          } else {
            previous = null
          }
        } else {
          previous = null
        }
      }
    })

    return previous
  }

  private getTopLevelDropTarget(clientY: number): { insertPos: number; y: number; isSamePosition?: boolean } | null {
    const doc = this.view.state.doc
    const gaps: { insertPos: number; y: number }[] = []

    let prevBottom: number | null = null
    doc.forEach((node, offset) => {
      const dom = this.view.nodeDOM(offset)
      if (!dom || !(dom instanceof HTMLElement)) return
      const rect = dom.getBoundingClientRect()

      if (prevBottom === null) {
        gaps.push({ insertPos: offset, y: rect.top })
      } else {
        gaps.push({ insertPos: offset, y: (prevBottom + rect.top) / 2 })
      }
      prevBottom = rect.bottom
      gaps.push({ insertPos: offset + node.nodeSize, y: rect.bottom })
    })

    const seen = new Set<number>()
    const uniqueGaps = gaps.filter(g => {
      if (seen.has(g.insertPos)) return false
      seen.add(g.insertPos)
      return true
    })

    let closest: { insertPos: number; y: number; dist: number } | null = null
    for (const gap of uniqueGaps) {
      const dist = Math.abs(clientY - gap.y)
      if (!closest || dist < closest.dist) {
        closest = { ...gap, dist }
      }
    }

    if (!closest) return null

    // Dropping at either edge of the dragged blocks leaves them in place, though
    // list items may still change indent. Dropping between them is not offered.
    const dragged = this.draggedRange()
    if (dragged && closest.insertPos >= dragged.from && closest.insertPos <= dragged.to) {
      if (closest.insertPos !== dragged.from && closest.insertPos !== dragged.to) return null
      return isListItemNode(this.draggedBlock?.node)
        ? { insertPos: dragged.from, y: closest.y, isSamePosition: true }
        : null
    }

    return closest
  }

  // The blocks a drop next to leaves in place: every dragged block when they are
  // consecutive, otherwise the block under the handle.
  private draggedRange(): { from: number; to: number } | null {
    if (!this.draggedBlock) return null
    const doc = this.view.state.doc
    return contiguousBlockRange(doc, this.draggedMultiBlocks ?? [this.draggedBlock.pos])
      ?? contiguousBlockRange(doc, [this.draggedBlock.pos])
  }

  // A dragged list item's indent once the block under the handle lands at
  // targetIndent, or null when it does not change.
  private shiftedIndent(node: PmNode, targetIndent: number, primaryOriginalIndent: number): number | null {
    if (!isListItemNode(node)) return null
    const current = node.attrs.indent || 0
    const indent = Math.max(0, Math.min(this.MAX_INDENT, targetIndent + current - primaryOriginalIndent))
    return indent === current ? null : indent
  }

  private showDropIndicator(target: { insertPos: number; y: number; isHeadingAppend?: boolean; headingPos?: number }) {
    // If dropping onto a collapsed heading, highlight the heading row
    if (target.isHeadingAppend && target.headingPos !== undefined) {
      this.dropIndicator.style.display = "none"
      const headingDom = this.view.nodeDOM(target.headingPos)
      if (headingDom && headingDom instanceof HTMLElement) {
        const rect = headingDom.getBoundingClientRect()
        this.headingHighlight.style.display = "block"
        this.headingHighlight.style.top = `${rect.top}px`
        this.headingHighlight.style.left = `${rect.left}px`
        this.headingHighlight.style.width = `${rect.width}px`
        this.headingHighlight.style.height = `${rect.height}px`
        this.headingHighlight.dataset.dropPos = String(target.insertPos)
        this.headingHighlight.dataset.targetIndent = "0"
      }
      return
    }

    // Otherwise show line indicator
    this.headingHighlight.style.display = "none"
    const editorRect = this.view.dom.getBoundingClientRect()
    this.dropIndicator.style.display = "block"
    this.dropIndicator.style.top = `${target.y - 1}px`
    this.dropIndicator.dataset.dropPos = String(target.insertPos)
    this.dropIndicator.dataset.targetIndent = String(this.targetIndent)

    const indentOffset = this.targetIndent * this.INDENT_MARGIN_PX
    this.dropIndicator.style.left = `${editorRect.left + indentOffset}px`
    this.dropIndicator.style.width = `${editorRect.width - indentOffset}px`
  }

  private onDrop = (e: DragEvent) => {
    e.preventDefault()
    e.stopPropagation()

    const pageDrop = this.findPageDropTarget(e)
    if (pageDrop) {
      const { doc } = this.view.state
      const blocks = this.draggedPositions().map((pos) => doc.nodeAt(pos)).filter(Boolean)
      this.cleanupDrag()
      void moveBlocksTo(this.view, blocks, pageDrop.target)
      return
    }

    // Check which indicator is visible to get the correct drop position
    // (must check visibility, not just dataset, to avoid using stale values from previous hover)
    const isHeadingHighlight = this.headingHighlight.style.display !== "none"
    const dropPosStr = isHeadingHighlight ? this.headingHighlight.dataset.dropPos : this.dropIndicator.dataset.dropPos
    const targetIndentStr = this.dropIndicator.dataset.targetIndent || this.headingHighlight.dataset.targetIndent
    const draggedBlock = this.draggedBlock
    const multiBlocks = this.draggedMultiBlocks
    const targetIndent = targetIndentStr ? parseInt(targetIndentStr, 10) : 0
    this.cleanupDrag()

    if (draggedBlock === null || !dropPosStr) return

    const dropPos = parseInt(dropPosStr, 10)
    const { state, dispatch } = this.view

    // Multi-block drag
    if (multiBlocks && multiBlocks.length > 1) {
      const primaryOriginalIndent = draggedBlock ? (draggedBlock.node.attrs.indent ?? 0) : 0
      this.dropMultiBlocks(state, dispatch, multiBlocks, dropPos, targetIndent, primaryOriginalIndent)
      return
    }

    // Single block drag
    const draggedPos = draggedBlock.pos
    const node = state.doc.nodeAt(draggedPos)
    if (!node) return

    const nodeSize = node.nodeSize

    // Check if this is a list item that needs indent change
    const isListItem = node.type.name === "bullet_item" || node.type.name === "numbered_item" || node.type.name === "task_item"
    const needsIndentChange = isListItem && targetIndent !== (node.attrs.indent || 0)

    // Only skip if same position AND no indent change needed
    if (dropPos >= draggedPos && dropPos <= draggedPos + nodeSize) {
      if (!needsIndentChange) return
      // Same position but indent changes - continue to apply indent change
    }

    let tr = state.tr

    // Check if this is an in-place indent change (not moving position)
    const isSamePosition = dropPos >= draggedPos && dropPos <= draggedPos + nodeSize

    if (needsIndentChange && isSamePosition) {
      // In-place indent change - just update the node attributes
      const newAttrs = { ...node.attrs, indent: targetIndent }
      tr = tr.setNodeMarkup(draggedPos, null, newAttrs)
    } else if (needsIndentChange) {
      // Moving position AND changing indent
      const newAttrs = { ...node.attrs, indent: targetIndent }
      const newNode = node.type.create(newAttrs, node.content, node.marks)

      if (dropPos > draggedPos) {
        tr = tr.insert(dropPos, newNode)
        tr = tr.delete(draggedPos, draggedPos + nodeSize)
      } else {
        tr = tr.delete(draggedPos, draggedPos + nodeSize)
        tr = tr.insert(dropPos, newNode)
      }
    } else {
      // No indent change, just moving position
      if (dropPos > draggedPos) {
        const slice = state.doc.slice(draggedPos, draggedPos + nodeSize)
        tr = tr.insert(dropPos, slice.content)
        tr = tr.delete(draggedPos, draggedPos + nodeSize)
      } else {
        const slice = state.doc.slice(draggedPos, draggedPos + nodeSize)
        tr = tr.delete(draggedPos, draggedPos + nodeSize)
        tr = tr.insert(dropPos, slice.content)
      }
    }

    // For in-place indent changes, keep the same position; otherwise calculate new position
    const newPos = isSamePosition ? draggedPos : (dropPos > draggedPos ? dropPos - nodeSize : dropPos)
    tr = tr.setSelection(NodeSelection.create(tr.doc, newPos))
    tr.setMeta(multiBlockSelectionKey, { selectedBlocks: [], anchorBlock: null })

    // Preserve collapsed heading state through the move
    const colState = collapsibleHeadingsKey.getState(state)
    if (colState && colState.collapsed.size > 0) {
      const newCollapsed = new Set<number>()
      for (const pos of colState.collapsed) {
        const remapped = pos === draggedPos ? newPos : tr.mapping.map(pos)
        const n = tr.doc.nodeAt(remapped)
        if (n && n.type.name === "heading") newCollapsed.add(remapped)
      }
      tr.setMeta(collapsibleHeadingsKey, { collapsed: newCollapsed })
    }

    dispatch(tr)
  }

  private dropMultiBlocks(state: typeof this.view.state, dispatch: typeof this.view.dispatch, positions: number[], dropPos: number, targetIndent: number = 0, primaryOriginalIndent: number = 0) {
    // Collect all selected block nodes with their info
    const blocks: { pos: number; size: number; node: PmNode }[] = []
    for (const pos of positions) {
      const node = state.doc.nodeAt(pos)
      if (!node) continue
      blocks.push({ pos, size: node.nodeSize, node })
    }

    if (blocks.length === 0) return

    // Dropped in place: only a changed indent moves anything
    const range = contiguousBlockRange(state.doc, blocks.map((b) => b.pos))
    if (range && (dropPos === range.from || dropPos === range.to)) {
      if (targetIndent === primaryOriginalIndent) return
      let tr = state.tr
      for (const b of blocks) {
        const indent = this.shiftedIndent(b.node, targetIndent, primaryOriginalIndent)
        if (indent !== null) tr = tr.setNodeMarkup(b.pos, null, { ...b.node.attrs, indent })
      }
      const selected = blocks.map((b) => b.pos)
      tr = tr.setSelection(NodeSelection.create(tr.doc, selected[0]))
      tr.setMeta(multiBlockSelectionKey, { selectedBlocks: selected, anchorBlock: selected[0] })
      dispatch(tr)
      return
    }

    // Check if drop position is inside any selected block
    for (const b of blocks) {
      if (dropPos >= b.pos && dropPos <= b.pos + b.size) return
    }

    let tr = state.tr

    // Delete all selected blocks in reverse order
    const reversed = [...blocks].reverse()
    for (const b of reversed) {
      const mappedPos = tr.mapping.map(b.pos)
      const node = tr.doc.nodeAt(mappedPos)
      if (!node) continue
      tr = tr.delete(mappedPos, mappedPos + node.nodeSize)
    }

    // Insert all blocks at drop position (mapped), applying indent to list items
    const mappedDrop = tr.mapping.map(dropPos)
    let insertPos = mappedDrop
    const newPositions: number[] = []
    for (const b of blocks) {
      // Apply indent to list items, preserving relative offsets from the primary block
      const indent = this.shiftedIndent(b.node, targetIndent, primaryOriginalIndent)
      const nodeToInsert = indent === null
        ? b.node
        : b.node.type.create({ ...b.node.attrs, indent }, b.node.content, b.node.marks)

      newPositions.push(insertPos)
      tr = tr.insert(insertPos, nodeToInsert)
      insertPos += nodeToInsert.nodeSize
    }

    // Select the first moved block
    if (newPositions.length > 0) {
      const firstNode = tr.doc.nodeAt(newPositions[0])
      if (firstNode) {
        tr = tr.setSelection(NodeSelection.create(tr.doc, newPositions[0]))
      }
    }

    // Update multi-block selection to new positions
    tr.setMeta(multiBlockSelectionKey, { selectedBlocks: newPositions, anchorBlock: newPositions[0] || null })

    // Preserve collapsed heading state through the move
    const colState = collapsibleHeadingsKey.getState(state)
    if (colState && colState.collapsed.size > 0) {
      const oldPosToNew = new Map(positions.map((oldPos, i) => [oldPos, newPositions[i]]))
      const newCollapsed = new Set<number>()
      for (const pos of colState.collapsed) {
        const remapped = oldPosToNew.has(pos) ? oldPosToNew.get(pos)! : tr.mapping.map(pos)
        const n = tr.doc.nodeAt(remapped)
        if (n && n.type.name === "heading") newCollapsed.add(remapped)
      }
      tr.setMeta(collapsibleHeadingsKey, { collapsed: newCollapsed })
    }

    dispatch(tr)
  }

  private onDragEnd = () => {
    this.cleanupDrag()
  }

  private cleanupDrag() {
    this.stopDragScroll()
    this.showPageDropTarget(null, 0, 0)
    this.dropIndicator.style.display = "none"
    this.headingHighlight.style.display = "none"
    this.handle.style.cursor = "grab"
    this.draggedBlock = null
    this.draggedMultiBlocks = null
    this.targetIndent = 0
    if (this.dragGhost) {
      this.dragGhost.remove()
      this.dragGhost = null
    }
    document.removeEventListener("dragend", this.onDragEnd)
    document.removeEventListener("dragover", this.onDragOver)
    document.removeEventListener("dragleave", this.onDragLeave)
    document.removeEventListener("drop", this.onDrop)

    // Clear multi-block selection after drag-n-drop
    const pluginState = multiBlockSelectionKey.getState(this.view.state)
    if (pluginState && pluginState.selectedBlocks && pluginState.selectedBlocks.length > 0) {
      const tr = this.view.state.tr.setMeta(multiBlockSelectionKey, {
        selectedBlocks: [],
        anchorBlock: null
      })
      this.view.dispatch(tr)
    }
  }

  update(_view: EditorView, previousState: import("prosemirror-state").EditorState) {
    const previousHandleState = blockDragHandleKey.getState(previousState)
    const handleState = blockDragHandleKey.getState(this.view.state)
    const contextMenuIntent =
      handleState &&
      previousHandleState &&
      handleState.contextMenuIntentRevision !==
        previousHandleState.contextMenuIntentRevision
        ? handleState.contextMenuIntent
        : null

    if (contextMenuIntent === "close") {
      this.closeContextMenu()
    } else if (contextMenuIntent === "toggle") {
      if (this.contextMenu) {
        this.closeContextMenu()
      } else {
        this.openContextMenuForSelectedBlocks()
      }
    }

    if (this.hoveredBlock !== null && this.draggedBlock === null) {
      const node = this.view.state.doc.nodeAt(this.hoveredBlock.pos)
      if (node) {
        this.positionHandle()
      } else {
        this.hideHandle()
      }
    }
  }

  destroy() {
    this.stopDragScroll()
    this.showPageDropTarget(null, 0, 0)
    if (this.mouseMoveRafId !== null) {
      cancelAnimationFrame(this.mouseMoveRafId)
      this.mouseMoveRafId = null
    }
    this.handle.remove()
    this.addButton.remove()
    this.dropIndicator.remove()
    this.headingHighlight.remove()
    this.styleEl.remove()
    this.closeContextMenu()
    if (this.dragGhost) {
      this.dragGhost.remove()
      this.dragGhost = null
    }
    if (this.selectionRect) {
      this.selectionRect.remove()
      this.selectionRect = null
    }
    this.stopAreaAutoScroll()
    document.removeEventListener("mousemove", this.onDocMouseMove)
    document.removeEventListener("mousedown", this.onDocMouseDown)
    document.removeEventListener("click", this.onDocClick)
    document.removeEventListener("keydown", this.onDocKeyDown)
    const surface = this.getAreaSelectionSurface()
    if (surface) {
      surface.removeEventListener("mousedown", this.onWrapperMouseDown, true)
      surface.removeEventListener("mousemove", this.onWrapperMouseMove)
      surface.removeEventListener("click", this.onWrapperClick, true)
      surface.style.cursor = ""
    }
    document.removeEventListener("mousemove", this.onAreaSelectMove)
    document.removeEventListener("mouseup", this.onAreaSelectEnd)
    document.removeEventListener("mouseup", this.onHandleSelectionMouseUp)
    if (this.scrollParent) {
      this.scrollParent.removeEventListener("scroll", this.onScroll)
    } else {
      window.removeEventListener("scroll", this.onScroll)
    }
    document.removeEventListener("dragend", this.onDragEnd)
    document.removeEventListener("dragover", this.onDragOver)
    document.removeEventListener("dragleave", this.onDragLeave)
    document.removeEventListener("drop", this.onDrop)
  }
}

export function blockDragHandlePlugin(_schema: Schema) {
  let viewInstance: BlockDragHandleView | null = null

  return new Plugin({
    key: blockDragHandleKey,
    state: {
      init(): BlockDragHandleState {
        return {
          contextMenuIntent: null,
          contextMenuIntentRevision: 0
        }
      },
      apply(transaction, value): BlockDragHandleState {
        const contextMenuIntent = transaction.getMeta(
          BLOCK_CONTEXT_MENU_INTENT_META
        ) as BlockContextMenuIntent | undefined
        if (!contextMenuIntent) return value
        return {
          contextMenuIntent,
          contextMenuIntentRevision:
            value.contextMenuIntentRevision + 1
        }
      }
    },
    view(editorView) {
      viewInstance = new BlockDragHandleView(editorView)
      return viewInstance
    },
    props: {
      handleDOMEvents: {
        dragstart(view, e) {
          // Check if this is a drag on a selected block (not from our handle)
          const sel = view.state.selection
          if (!(sel instanceof NodeSelection)) return false

          // Get the position of the selected node
          const blockPos = sel.from

          // If we have a view instance, use our custom drag
          if (viewInstance) {
            const handled = viewInstance.startDragFromBlock(e, blockPos)
            if (handled) {
              // Don't prevent default - we need the drag to work
              // But we've set up our custom ghost and listeners
              return false
            }
          }
          return false
        }
      }
    }
  })
}
