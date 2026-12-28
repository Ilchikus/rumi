import { useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, ReactElement } from "react"
import { FileText } from "@phosphor-icons/react/dist/csr/FileText"
import { Folder } from "@phosphor-icons/react/dist/csr/Folder"
import { Table } from "@phosphor-icons/react/dist/csr/Table"
import { readRecentDocuments } from "../../../lib/recentDocuments"
import { cn } from "../../../lib/utils"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../ui/dialog"
import { Input } from "../../ui/input"
import { searchMentionItems } from "./mentionSearch"
import type { BlockMoveTarget } from "./moveBlocks"
import type { MigratedEditorDocument } from "./platform"

const MAX_RESULTS = 50

/** Search results, or without a query the recently opened items first. */
export function blockMoveDestinations(
  documents: readonly MigratedEditorDocument[],
  currentPath: string,
  query: string,
  recentPaths: readonly string[]
): MigratedEditorDocument[] {
  const available = documents.filter((document) => document.kind === "database" || document.path !== currentPath)
  if (query.trim()) {
    return searchMentionItems(available, query, (item) => item.title, (item) => item.nodePath).slice(0, MAX_RESULTS)
  }
  const recency = new Map(recentPaths.map((path, index) => [path, index]))
  const rank = (document: MigratedEditorDocument) =>
    recency.get(document.nodePath) ?? recency.get(document.path) ?? Number.MAX_SAFE_INTEGER
  return [...available].sort((left, right) => rank(left) - rank(right)).slice(0, MAX_RESULTS)
}

export function blockMoveTarget(document: MigratedEditorDocument): BlockMoveTarget {
  return document.kind === "database"
    ? { kind: "database", path: document.nodePath, title: document.title }
    : { kind: "page", path: document.path, title: document.title }
}

export function BlockMoveDialog({
  count,
  documents,
  currentPath,
  workspaceKey,
  onMove,
  onClose
}: {
  /** How many blocks move, or 0 while the dialog is closed. */
  count: number
  documents: readonly MigratedEditorDocument[]
  currentPath: string
  workspaceKey: string
  onMove: (target: BlockMoveTarget) => void
  onClose: () => void
}): ReactElement {
  const open = count > 0
  const [query, setQuery] = useState("")
  const [activeIndex, setActiveIndex] = useState(0)
  const activeRef = useRef<HTMLButtonElement>(null)
  const recentPaths = useMemo(
    () => open ? readRecentDocuments(window.localStorage, workspaceKey).map((recent) => recent.nodePath) : [],
    [open, workspaceKey]
  )
  const destinations = useMemo(
    () => open ? blockMoveDestinations(documents, currentPath, query, recentPaths) : [],
    [currentPath, documents, open, query, recentPaths]
  )

  useEffect(() => {
    if (open) setQuery("")
  }, [open])
  useEffect(() => setActiveIndex(0), [open, query])
  useEffect(() => activeRef.current?.scrollIntoView({ block: "nearest" }), [activeIndex])

  const choose = (document: MigratedEditorDocument | undefined) => {
    if (document) onMove(blockMoveTarget(document))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      setActiveIndex((index) => Math.max(0, Math.min(destinations.length - 1, index + step)))
    } else if (event.key === "Enter") {
      event.preventDefault()
      choose(destinations[activeIndex])
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        data-rumi-block-move=""
        // The editor takes the focus back itself.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Move {count === 1 ? "block" : `${count} blocks`} to</DialogTitle>
          <DialogDescription>
            Blocks go to the end of a page. In a database they become a new item.
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={query}
          placeholder="Search pages, folders, and databases"
          aria-label="Search destinations"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="h-72 overflow-auto rounded-md border border-border p-1" role="listbox" aria-label="Destinations">
          {destinations.map((document, index) => {
            const folder = document.nodePath.split("/").slice(0, -1).join(" / ")
            return (
              <button
                key={document.path}
                ref={index === activeIndex ? activeRef : undefined}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                tabIndex={-1}
                className={cn(
                  "flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-none",
                  index === activeIndex && "bg-accent text-accent-foreground"
                )}
                onMouseMove={() => setActiveIndex(index)}
                onClick={() => choose(document)}
              >
                <span className="grid h-5 w-5 shrink-0 place-items-center text-neutral-400">
                  {document.kind === "database" ? <Table size={16} />
                    : document.kind === "page" ? <FileText size={16} /> : <Folder size={16} />}
                </span>
                <span className="min-w-0 truncate">{document.title}</span>
                {folder && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{folder}</span>}
                {document.kind === "database" && (
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">New item</span>
                )}
              </button>
            )
          })}
          {destinations.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">Nothing found.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
