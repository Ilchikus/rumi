import type { BlockMoveTarget } from "./moveBlocks"

/** Marks an element outside the text on which dragged blocks can be dropped. */
export function blockDropTargetProps(
  kind: "page" | "database" | "record",
  path: string,
  title: string
): Record<`data-block-drop-${"target" | "path" | "title"}`, string> {
  return {
    "data-block-drop-target": kind,
    "data-block-drop-path": path,
    "data-block-drop-title": title
  }
}

export interface BlockDropTarget {
  element: HTMLElement
  target: BlockMoveTarget
  /** The gap between two database items, instead of the element itself. */
  edge: "top" | "bottom" | null
}

const ROW_EDGE = 0.25

/**
 * The page or database below a dragged block. The middle of a database row is
 * that item's page; its edges and the rest of the table make a new item.
 */
export function blockDropTargetAt(
  origin: EventTarget | null,
  clientY: number,
  currentPath: string
): BlockDropTarget | null {
  const element = origin instanceof Element
    ? origin.closest<HTMLElement>("[data-block-drop-target]")
    : null
  if (!element) return null

  const { blockDropTarget: kind, blockDropPath: path = "", blockDropTitle: title = "" } = element.dataset
  if (kind === "database") return { element, target: { kind, path, title }, edge: null }

  if (kind === "record") {
    const { top, height } = element.getBoundingClientRect()
    const offset = height > 0 ? (clientY - top) / height : 0.5
    const edge = offset < ROW_EDGE ? "top" : offset > 1 - ROW_EDGE ? "bottom" : null
    const database = element.parentElement?.closest<HTMLElement>('[data-block-drop-target="database"]')
    if (edge && database) {
      return {
        element,
        target: {
          kind: "database",
          path: database.dataset.blockDropPath ?? "",
          title: database.dataset.blockDropTitle ?? ""
        },
        edge
      }
    }
  }

  return path === currentPath ? null : { element, target: { kind: "page", path, title }, edge: null }
}

export function blockDropHint({ target }: BlockDropTarget): string {
  return target.kind === "database" ? `New item in ${target.title}` : `Move to ${target.title}`
}
