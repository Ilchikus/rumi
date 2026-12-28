import type { Node as ProseMirrorNode } from "prosemirror-model"
import { closeHistory } from "prosemirror-history"
import type { EditorState } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { isHiddenFromTree, sanitizeWorkspaceName } from "@rumi/workspace-format"
import { serializeMarkdown } from "./markdown"
import { migratedEditorPlatform, reportEditorError } from "./platform"
import { withListChildren } from "./plugins/blockDragHandle"
import { collapsibleHeadingsKey, findSectionEnd } from "./plugins/collapsibleHeadings"
import {
  createDeleteBlocksTransaction,
  currentTopLevelBlockPos,
  multiBlockSelectionKey
} from "./plugins/multiBlockSelection"

export interface BlockMoveTarget {
  /** Add to the end of a page, or create a new item in a database. */
  kind: "page" | "database"
  /** The page's file or folder, or the database folder. */
  path: string
  title: string
}

const MAX_RECORD_NAME_LENGTH = 100
const MAX_RECORD_NAME_BYTES = 200
const TITLE_BLOCKS = new Set(["paragraph", "heading", "bullet_item", "numbered_item", "task_item"])

/** Blocks that are being moved, so a repeated drop or key press is ignored. */
const movingBlocks = new WeakSet<ProseMirrorNode>()

/**
 * The top-level blocks a move takes: the given or highlighted ones, or the one
 * with the caret, with nested list items and the sections of collapsed headings.
 */
export function blocksToMove(state: EditorState, requested?: readonly number[]): ProseMirrorNode[] {
  const highlighted = multiBlockSelectionKey.getState(state)?.selectedBlocks ?? []
  const current = currentTopLevelBlockPos(state)
  const start = requested ?? (highlighted.length > 0 ? highlighted : current === null ? [] : [current])
  const collapsed = collapsibleHeadingsKey.getState(state)?.collapsed
  const positions = new Set<number>()

  for (const position of start) {
    if (position < 0 || position >= state.doc.content.size || state.doc.resolve(position).depth !== 0) continue
    const node = state.doc.nodeAt(position)
    if (!node) continue
    positions.add(position)
    if (node.type.name !== "heading" || !collapsed?.has(position)) continue
    const sectionEnd = findSectionEnd(state.doc, position, Number(node.attrs.level))
    for (let next = position + node.nodeSize; next < sectionEnd;) {
      positions.add(next)
      next += state.doc.nodeAt(next)!.nodeSize
    }
  }

  return withListChildren(state.doc, [...positions].sort((left, right) => left - right))
    .map((position: number) => state.doc.nodeAt(position)!)
}

export function blocksMarkdown(blocks: readonly ProseMirrorNode[]): string {
  const doc = blocks[0]?.type.schema.topNodeType.create(null, [...blocks])
  return doc ? serializeMarkdown(doc) : ""
}

/**
 * The name and body of a database item made from blocks. The first block names
 * the item. It is left out of the body only when the name repeats it exactly.
 */
export function recordFromBlocks(blocks: readonly ProseMirrorNode[]): { name?: string; markdownBody: string } {
  const filled = blocks.findIndex((block) => !isEmptyBlock(block))
  const first = blocks[filled]
  if (!first) return { markdownBody: "" }

  const text = TITLE_BLOCKS.has(first.type.name) ? first.textContent : ""
  const name = recordName(text)
  const repeated = name !== "" && name === text && first.childCount === 1 && first.firstChild!.isText &&
    first.firstChild!.marks.length === 0 && first.attrs.checked !== true
  return {
    ...(name ? { name } : {}),
    markdownBody: blocksMarkdown(blocks.slice(repeated ? filled + 1 : filled))
  }
}

function recordName(text: string): string {
  let name = sanitizeWorkspaceName(text.trim().split("\n")[0] ?? "").sanitized
    .replace(/\s+/gu, " ")
    .replace(/^[.\s]+/u, "")
  while (name.length > MAX_RECORD_NAME_LENGTH || new TextEncoder().encode(name).length > MAX_RECORD_NAME_BYTES) {
    name = [...name].slice(0, -1).join("")
  }
  name = name.trim()
  // `Tasks.md` would lose its ending, and `Tasks.db` would name the file of the
  // database itself.
  return /\.(?:md|db|index)$/iu.test(name) || isHiddenFromTree(`${name}.md`) ? "" : name
}

function isEmptyBlock(block: ProseMirrorNode): boolean {
  return block.type.name === "paragraph" && block.content.size === 0
}

/**
 * Removes moved blocks from the document as it is now. Documents share
 * unchanged nodes between versions, so a block edited during the move is a
 * different node: it stays, and nothing typed in the meantime is lost.
 */
function removeMovedBlocks(view: EditorView, blocks: readonly ProseMirrorNode[]): number {
  const remaining = [...blocks]
  const positions: number[] = []
  view.state.doc.forEach((node, position) => {
    const index = remaining.indexOf(node)
    if (index < 0) return
    remaining.splice(index, 1)
    positions.push(position)
  })
  const transaction = createDeleteBlocksTransaction(view.state, positions)
  if (transaction) view.dispatch(closeHistory(transaction))
  return positions.length
}

/** Writes the blocks to the target first and only then removes them here. */
export async function moveBlocksTo(
  view: EditorView,
  requested: readonly ProseMirrorNode[],
  target: BlockMoveTarget
): Promise<boolean> {
  const { api, documentKey, onBlocksMoved, onMessage } = migratedEditorPlatform()
  const blocks = requested.filter((block) => !movingBlocks.has(block))
  if (!api || blocks.length === 0) return false
  if (blocks.every(isEmptyBlock)) {
    onMessage?.("There is nothing to move in an empty block.")
    return false
  }

  blocks.forEach((block) => movingBlocks.add(block))
  try {
    let path = target.path
    if (target.kind === "database") {
      const created = await api.createDatabaseRecord({
        databasePath: target.path,
        ...recordFromBlocks(blocks),
        sourcePath: documentKey
      })
      path = created.path
    } else {
      await api.appendToPage({ path, markdownBody: blocksMarkdown(blocks), sourcePath: documentKey })
    }

    const removed = view.isDestroyed || migratedEditorPlatform().documentKey !== documentKey
      ? 0
      : removeMovedBlocks(view, blocks)
    onBlocksMoved?.({
      path,
      title: target.title,
      created: target.kind === "database",
      keptOriginals: removed < blocks.length
    })
    return true
  } catch (error) {
    reportEditorError(error)
    return false
  } finally {
    blocks.forEach((block) => movingBlocks.delete(block))
  }
}
