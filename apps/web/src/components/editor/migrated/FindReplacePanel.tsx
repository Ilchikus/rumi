import { useCallback, useEffect, useRef, useState } from "react"
import type { KeyboardEvent, MouseEvent, ReactElement, ReactNode } from "react"
import { createPortal } from "react-dom"
import { CaretDown } from "@phosphor-icons/react/dist/csr/CaretDown"
import { CaretUp } from "@phosphor-icons/react/dist/csr/CaretUp"
import { X } from "@phosphor-icons/react/dist/csr/X"
import type { EditorView } from "prosemirror-view"
import { cn } from "../../../lib/utils"
import { redoEditorChange, undoEditorChange } from "./editorHistory"
import {
  closeFind,
  moveToMatch,
  replaceActiveMatch,
  replaceAllMatches,
  setFindQuery,
  type FindReplaceState
} from "./plugins/findReplace"

interface FindOptions {
  caseSensitive: boolean
  wholeWord: boolean
  regexp: boolean
}

const FIELD_CLASS =
  "h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
const TEXT_BUTTON_CLASS =
  "h-8 shrink-0 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-accent disabled:cursor-default disabled:opacity-50"

export function isFindReplaceShortcut(
  event: Pick<globalThis.KeyboardEvent, "code" | "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing">
): boolean {
  return (event.code === "KeyF" || event.key.toLowerCase() === "f") &&
    event.shiftKey && !event.altKey && !event.isComposing &&
    event.metaKey !== event.ctrlKey
}

export function findStatus(state: Pick<FindReplaceState, "query" | "matches" | "active" | "invalid"> | null): string {
  if (state?.invalid) return "Invalid expression"
  if (!state?.query?.search) return ""
  return state.matches.length === 0 ? "No results" : `${state.active + 1} of ${state.matches.length}`
}

export function FindReplacePanel({
  view,
  state,
  initialSearch,
  focusRequest,
  onClose
}: {
  view: EditorView
  state: FindReplaceState | null
  initialSearch: string
  /** Changes when the shortcut is pressed again while the panel is open. */
  focusRequest: number
  onClose: () => void
}): ReactElement {
  const [search, setSearch] = useState(initialSearch)
  const [replacement, setReplacement] = useState("")
  const [options, setOptions] = useState<FindOptions>({ caseSensitive: false, wholeWord: false, regexp: false })
  const [replacedCount, setReplacedCount] = useState<number | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // After a replacement, undo in the panel belongs to the document, not to the
  // text field, until that field is edited again.
  const undoesDocumentRef = useRef(false)

  useEffect(() => {
    if (searchRef.current && initialSearch !== searchRef.current.value) setSearch(initialSearch)
    searchRef.current?.focus({ preventScroll: true })
    // After React has written a new search into the field.
    const frame = requestAnimationFrame(() => searchRef.current?.select())
    return () => cancelAnimationFrame(frame)
  }, [focusRequest, initialSearch])

  useEffect(() => {
    setFindQuery(view, { search, ...options })
  }, [options, search, view])

  const close = useCallback(() => {
    closeFind(view)
    onClose()
  }, [onClose, view])

  const replaceNext = () => {
    if (!replaceActiveMatch(view, replacement)) return
    undoesDocumentRef.current = true
    setReplacedCount(null)
  }
  const replaceAll = () => {
    const count = replaceAllMatches(view, replacement)
    if (count === 0) return
    undoesDocumentRef.current = true
    setReplacedCount(count)
    // The buttons are disabled without matches and would drop the focus.
    searchRef.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (
      undoesDocumentRef.current && event.key.toLowerCase() === "z" &&
      event.metaKey !== event.ctrlKey && !event.altKey
    ) {
      event.preventDefault()
      const command = event.shiftKey ? redoEditorChange : undoEditorChange
      command(view.state, view.dispatch)
      setReplacedCount(null)
    }
  }

  const hasMatches = Boolean(state && state.matches.length > 0)
  const status = replacedCount === null ? findStatus(state) : `${replacedCount} replaced`

  return createPortal(
    <div
      role="dialog"
      aria-label="Find and replace"
      data-rumi-find-replace=""
      data-rumi-editor-overlay=""
      className="fixed right-4 top-14 z-40 grid w-[min(28rem,calc(100vw-2rem))] gap-2 rounded-md border border-border bg-background p-2 text-foreground shadow-lg"
      onKeyDown={onKeyDown}
    >
      <div className="flex items-center gap-1.5">
        <input
          ref={searchRef}
          value={search}
          placeholder="Find"
          aria-label="Find"
          aria-invalid={state?.invalid || undefined}
          spellCheck={false}
          className={FIELD_CLASS}
          onChange={(event) => {
            undoesDocumentRef.current = false
            setReplacedCount(null)
            setSearch(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return
            event.preventDefault()
            moveToMatch(view, event.shiftKey ? -1 : 1)
          }}
        />
        <OptionButton label="Match case" active={options.caseSensitive}
          onClick={() => setOptions((current) => ({ ...current, caseSensitive: !current.caseSensitive }))}>Aa</OptionButton>
        <OptionButton label="Whole word" active={options.wholeWord}
          onClick={() => setOptions((current) => ({ ...current, wholeWord: !current.wholeWord }))}>
          <span className="underline underline-offset-2">ab</span>
        </OptionButton>
        <OptionButton label="Regular expression" active={options.regexp}
          onClick={() => setOptions((current) => ({ ...current, regexp: !current.regexp }))}>.*</OptionButton>
        <IconButton label="Close find and replace" onClick={close}><X size={14} /></IconButton>
      </div>
      <div className="flex items-center gap-1.5">
        <input
          value={replacement}
          placeholder="Replace"
          aria-label="Replace with"
          spellCheck={false}
          className={FIELD_CLASS}
          onChange={(event) => {
            undoesDocumentRef.current = false
            setReplacement(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (event.altKey && (event.metaKey || event.ctrlKey)) replaceAll()
            else replaceNext()
          }}
        />
        <button type="button" className={TEXT_BUTTON_CLASS} disabled={!hasMatches} onMouseDown={keepFocus} onClick={replaceNext}>Replace</button>
        <button type="button" className={TEXT_BUTTON_CLASS} disabled={!hasMatches} onMouseDown={keepFocus} onClick={replaceAll}>Replace all</button>
      </div>
      <div className="flex h-6 items-center gap-1 pl-1">
        <span
          role="status"
          className={cn("mr-auto text-xs tabular-nums text-muted-foreground", state?.invalid && "text-destructive")}
        >
          {status}
        </span>
        <IconButton label="Previous match" disabled={!hasMatches} onClick={() => moveToMatch(view, -1)}><CaretUp size={14} /></IconButton>
        <IconButton label="Next match" disabled={!hasMatches} onClick={() => moveToMatch(view, 1)}><CaretDown size={14} /></IconButton>
      </div>
    </div>,
    document.body
  )
}

/** Pressing a button leaves the caret in its text field. */
function keepFocus(event: MouseEvent): void {
  event.preventDefault()
}

function OptionButton({ label, active, onClick, children }: {
  label: string
  active: boolean
  onClick: () => void
  children: ReactNode
}): ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-md font-mono text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
        active && "bg-accent text-foreground ring-1 ring-inset ring-border"
      )}
      onMouseDown={keepFocus}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function IconButton({ label, disabled = false, onClick, children }: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50"
      onMouseDown={keepFocus}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
