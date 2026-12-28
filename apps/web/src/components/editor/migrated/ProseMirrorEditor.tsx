// @ts-nocheck -- functionality-first migration from the proven Rumi editor
import { forwardRef, useEffect, useRef, useCallback, useImperativeHandle, useState, MouseEvent } from "react"
import type { RumiApiClient } from "@rumi/api-client"
import type { EditorToolbarMode, ImageAlignment, PagePresentation } from "@rumi/contracts"
import type { DatabaseRefreshRevisions } from "../../database/databaseRefresh"
import { cn } from "../../../lib/utils"
import type { Node as ProseMirrorNode } from "prosemirror-model"
import { EditorState, TextSelection } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import "prosemirror-view/style/prosemirror.css"
import "prosemirror-tables/style/tables.css"
import "./editor.css"
import { history } from "prosemirror-history"
import { baseKeymap } from "prosemirror-commands"
import { keymap } from "prosemirror-keymap"
import { schema } from "./schema"
import { documentOutlinePlugin, type DocumentOutlineEntry } from "./plugins/documentOutline"
import { internalLinkPreviewPlugin } from "./plugins/internalLinkPreview"
import { restoreTableWidths, tableWidthMemoryPlugin, tableWidthStorageKey } from "./tableWidthMemory"
import { buildKeymap } from "./keymap"
import { inactiveBlockSelectionPlugin } from "./inactiveBlockSelection"
import { structuralCaretPlugin } from "./plugins/structuralCaret"
import { mermaidModePlugin } from "./plugins/mermaidMode"
import { buildInputRules, inlineCodeInputSessionPlugin } from "./inputrules"
import { parseMarkdown, serializeMarkdown } from "./markdown"
import { taskListPlugin } from "./plugins/taskList"
import { numberedListPlugin } from "./plugins/numberedList"
import { slashCommandsPlugin } from "./plugins/slashCommands"
import {
  selectionToolbarPlugin,
  setSelectionToolbarPreferences
} from "./plugins/selectionToolbar"
import { linkPlugin } from "./plugins/linkPlugin"
import { atMentionPlugin, FileItem } from "./plugins/atMention"
import { blockDragHandlePlugin } from "./plugins/blockDragHandle"
import {
  multiBlockSelectionPlugin,
  selectEveryBlock
} from "./plugins/multiBlockSelection"
import { tableEditing, columnResizing } from "prosemirror-tables"
import { codeBlockNodeView } from "./plugins/codeBlockView"
import { codeHighlightPlugin } from "./plugins/codeHighlight"
import { fileNodeView } from "./plugins/fileNodeView"
import { imageNodeView } from "./plugins/imageNodeView"
import {
  applyImagePresentationToDocument,
  applyImagePresentationToView,
  IMAGE_PRESENTATION_TRANSACTION_META
} from "./imagePresentation"
import { mermaidNodeView } from "./plugins/mermaidNodeView"
import { databaseEmbedNodeView } from "./plugins/databaseEmbedNodeView"
import { linkMarkerNodeView } from "./plugins/linkMarkerNodeView"
import { pasteHandlerPlugin } from "./plugins/pasteHandler"
import { collapsibleHeadingsPlugin, headingNodeView } from "./plugins/collapsibleHeadings"
import { collapsedHeadingsStorageKey } from "./headingCollapseMemory"
import { createDocumentEndClickTransaction } from "./documentEnd"
import {
  inlineReplacementsPlugin,
  setInlineReplacementsEnabled
} from "./plugins/inlineReplacements"
import {
  emojiSuggestionsPlugin,
  setEmojiSuggestionsEnabled
} from "./plugins/emojiSuggestions"
import { setMigratedEditorPlatform, type BlocksMoved } from "./platform"
import { BlockMoveDialog } from "./BlockMoveDialog"
import { blocksToMove, moveBlocksTo, type BlockMoveTarget } from "./moveBlocks"
import { FindReplacePanel, isFindReplaceShortcut } from "./FindReplacePanel"
import { findReplaceKey, findReplacePlugin, selectedSearchText, type FindReplaceState } from "./plugins/findReplace"

export interface RumiBlockEditorHandle {
  focus: () => void
  selectAllBlocks: () => boolean
  getMarkdown: () => string
  markClean: (markdown: string) => void
  activeDocumentKey: () => string | null
  documentRevision: () => number
  prependTitleContent: (text: string, expectedDocumentKey: string) => boolean
  canUndoTitleContent: (text: string, expectedDocumentKey: string) => boolean
  undoTitleContent: (text: string, expectedDocumentKey: string) => boolean
}

export interface RumiDocumentLink {
  path: string
  nodePath: string
  title: string
  kind: "workspace" | "folder" | "database" | "page"
}

export interface RumiBlockEditorProps {
  api?: RumiApiClient
  databaseRefreshRevisions?: DatabaseRefreshRevisions
  workspaceKey?: string
  documentKey: string
  markdown: string
  documents?: readonly RumiDocumentLink[]
  onOpenDocument?: (path: string, target?: "current" | "new") => void
  onUploadAsset?: (file: File) => Promise<string>
  onMessage?: (message: string) => void
  onBlocksMoved?: (move: BlocksMoved) => void
  highlightMisspellings?: boolean
  inlineReplacements?: boolean
  emojiSuggestions?: boolean
  editorToolbar?: EditorToolbarMode
  allowedUploadFileTypes?: readonly string[]
  readOnly?: boolean
  presentation?: PagePresentation | undefined
  onImageResize?: ((imageSrc: string, widthPx: number) => void | Promise<void>) | undefined
  onImageAlignmentChange?: ((imageSrc: string, alignment: ImageAlignment) => void | Promise<void>) | undefined
  /** Receives the live heading outline, and null when this editor closes. */
  onOutlineChange?: (headings: readonly DocumentOutlineEntry[] | null) => void
  onDirty: () => void
}

export const ProseMirrorEditor = forwardRef<RumiBlockEditorHandle, RumiBlockEditorProps>(
function ProseMirrorEditor(
  {
    api,
    databaseRefreshRevisions = {},
    workspaceKey = "",
    documentKey,
    markdown,
    documents = [],
    onOpenDocument,
    onUploadAsset,
    onMessage,
    onBlocksMoved,
    highlightMisspellings = false,
    inlineReplacements = true,
    emojiSuggestions = true,
    editorToolbar = "floating",
    allowedUploadFileTypes = [],
    readOnly = false,
    presentation,
    onImageResize,
    onImageAlignmentChange,
    onOutlineChange,
    onDirty
  },
  ref
) {
  const editorRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const activeDocumentKeyRef = useRef<string | null>(null)
  const documentRevisionRef = useRef(0)
  const titleContentUndoRef = useRef<{
    documentKey: string
    text: string
    originalDoc: ProseMirrorNode
    doc: ProseMirrorNode
  } | null>(null)
  const contentRef = useRef(markdown)
  const onDirtyRef = useRef(onDirty)
  onDirtyRef.current = onDirty
  const onImageResizeRef = useRef(onImageResize)
  onImageResizeRef.current = onImageResize
  const onImageAlignmentChangeRef = useRef(onImageAlignmentChange)
  onImageAlignmentChangeRef.current = onImageAlignmentChange
  const onOutlineChangeRef = useRef(onOutlineChange)
  onOutlineChangeRef.current = onOutlineChange
  const imagePresentationEnabled = Boolean(onImageResize || onImageAlignmentChange)
  // RAF handle for deferred serializeMarkdown — avoids blocking the synchronous keystroke path
  const serializeRafRef = useRef<number | null>(null)
  const filesRef = useRef<FileItem[]>([])
  const [findSession, setFindSession] = useState<{ view: EditorView; id: number; search: string } | null>(null)
  const [findState, setFindState] = useState<FindReplaceState | null>(null)
  const [moveRequest, setMoveRequest] = useState<{ view: EditorView; blocks: ProseMirrorNode[] } | null>(null)

  useEffect(() => {
    filesRef.current = documents.map((document) => ({
      name: document.title || document.path.split("/").at(-1) || document.path,
      path: document.path,
      kind: document.kind
    }))
  }, [documents])

  const requestBlockMove = useCallback((positions?: readonly number[]) => {
    const view = viewRef.current
    const blocks = view ? blocksToMove(view.state, positions) : []
    if (!view || blocks.length === 0) return false
    setMoveRequest({ view, blocks })
    return true
  }, [])
  const closeBlockMove = useCallback(() => {
    setMoveRequest(null)
    viewRef.current?.focus()
  }, [])
  const moveRequestedBlocks = useCallback((target: BlockMoveTarget) => {
    closeBlockMove()
    if (moveRequest) void moveBlocksTo(moveRequest.view, moveRequest.blocks, target)
  }, [closeBlockMove, moveRequest])

  useEffect(() => {
    setMigratedEditorPlatform({
      api,
      databaseRefreshRevisions,
      workspaceKey,
      documentKey,
      documents,
      openDocument: onOpenDocument,
      uploadAsset: onUploadAsset,
      onMessage,
      requestBlockMove: api && !readOnly ? requestBlockMove : undefined,
      onBlocksMoved
    })
  }, [
    api,
    databaseRefreshRevisions,
    workspaceKey,
    documentKey,
    documents,
    onBlocksMoved,
    onMessage,
    onOpenDocument,
    onUploadAsset,
    readOnly,
    requestBlockMove
  ])

  // Callback to get files (stable reference for plugin)
  const getFiles = useCallback(() => filesRef.current, [])

  // Initialize editor
  useEffect(() => {
    if (!editorRef.current) return

    const doc = applyImagePresentationToDocument(
      restoreTableWidths(parseMarkdown(markdown, schema), tableWidthStorageKey(workspaceKey, documentKey)),
      presentation
    )

    const state = EditorState.create({
      doc,
      plugins: [
        documentOutlinePlugin({ onHeadingsChange: (headings) => onOutlineChangeRef.current?.(headings) }),
        collapsibleHeadingsPlugin(collapsedHeadingsStorageKey(workspaceKey, documentKey)),
        inlineCodeInputSessionPlugin(schema),
        buildInputRules(schema),
        inlineReplacementsPlugin(schema, inlineReplacements),
        emojiSuggestionsPlugin(schema, {
          enabled: emojiSuggestions,
          workspaceKey
        }),
        inactiveBlockSelectionPlugin(),
        structuralCaretPlugin(),
        mermaidModePlugin(),
        multiBlockSelectionPlugin(schema),
        buildKeymap(schema),
        keymap(baseKeymap),
        history(),
        pasteHandlerPlugin(schema),
        taskListPlugin(schema),
        numberedListPlugin(),
        blockDragHandlePlugin(schema),
        slashCommandsPlugin(schema),
        selectionToolbarPlugin(schema, editorToolbar, allowedUploadFileTypes),
        linkPlugin(schema),
        internalLinkPreviewPlugin(),
        atMentionPlugin(schema, getFiles),
        columnResizing(),
        tableWidthMemoryPlugin(tableWidthStorageKey(workspaceKey, documentKey)),
        tableEditing(),
        codeHighlightPlugin(),
        findReplacePlugin({ onChange: setFindState }),
      ]
    })

    const view = new EditorView(editorRef.current, {
      state,
      editable: () => !readOnly,
      attributes: {
        spellcheck: highlightMisspellings ? "true" : "false"
      },
      nodeViews: {
        heading: (node, view, getPos) => headingNodeView(node, view, getPos),
        code_block: (node, view, getPos) => codeBlockNodeView(node, view, getPos),
        file_embed: (node, view, getPos) => fileNodeView(node, view, getPos),
        image: (node, view, getPos) => imageNodeView(node, view, getPos, {
          resizable: Boolean(onImageResizeRef.current),
          onResize: (imageSrc, widthPx) => onImageResizeRef.current?.(imageSrc, widthPx),
          onAlignmentChange: (imageSrc, alignment) =>
            onImageAlignmentChangeRef.current?.(imageSrc, alignment)
        }),
        mermaid: (node, view, getPos) => mermaidNodeView(node, view, getPos),
        database_embed: (node, view, getPos) => databaseEmbedNodeView(node, view, getPos),
        link_marker: (node) => linkMarkerNodeView(node),
      },
      dispatchTransaction(transaction) {
        const newState = view.state.apply(transaction)
        view.updateState(newState)

        if (
          transaction.docChanged &&
          !transaction.getMeta(IMAGE_PRESENTATION_TRANSACTION_META)
        ) {
          documentRevisionRef.current += 1
          if (serializeRafRef.current !== null) cancelAnimationFrame(serializeRafRef.current)
          serializeRafRef.current = requestAnimationFrame(() => {
            serializeRafRef.current = null
            const markdown = serializeMarkdown(view.state.doc)
            contentRef.current = markdown
            onDirtyRef.current()
          })
        }
      }
    })

    viewRef.current = view
    activeDocumentKeyRef.current = documentKey
    titleContentUndoRef.current = null

    // Focus editor and place cursor at start of first block
    view.focus()
    const $pos = view.state.doc.resolve(1)
    view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))

    return () => {
      if (serializeRafRef.current !== null) cancelAnimationFrame(serializeRafRef.current)
      view.destroy()
      viewRef.current = null
      if (activeDocumentKeyRef.current === documentKey) {
        activeDocumentKeyRef.current = null
      }
      titleContentUndoRef.current = null
      setFindSession(null)
      setFindState(null)
      setMoveRequest(null)
    }
  }, [documentKey, getFiles, imagePresentationEnabled])

  useEffect(() => {
    if (readOnly) {
      setFindSession(null)
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isFindReplaceShortcut(event)) return
      const view = viewRef.current
      // An open dialog owns the keyboard; the page behind it is not in use.
      if (!view || document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return
      event.preventDefault()
      const search = selectedSearchText(view.state)
      // Pressed again: search for the current selection, or return to the field.
      setFindSession((current) => ({
        view,
        id: (current?.id ?? 0) + 1,
        search: search || (current?.view === view ? findReplaceKey.getState(view.state)?.query?.search ?? "" : "")
      }))
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [readOnly])

  const closeFindPanel = useCallback(() => setFindSession(null), [])

  useEffect(() => {
    viewRef.current?.setProps({ editable: () => !readOnly })
  }, [readOnly])

  useEffect(() => {
    viewRef.current?.dom.setAttribute(
      "spellcheck",
      highlightMisspellings ? "true" : "false"
    )
  }, [highlightMisspellings])

  useEffect(() => {
    const view = viewRef.current
    if (view) setInlineReplacementsEnabled(view, inlineReplacements)
  }, [inlineReplacements])

  useEffect(() => {
    const view = viewRef.current
    if (view) setEmojiSuggestionsEnabled(view, emojiSuggestions)
  }, [emojiSuggestions])

  useEffect(() => {
    const view = viewRef.current
    if (view) {
      setSelectionToolbarPreferences(view, {
        mode: editorToolbar,
        allowedUploadFileTypes
      })
    }
  }, [allowedUploadFileTypes, editorToolbar])

  useEffect(() => {
    const view = viewRef.current
    if (view) applyImagePresentationToView(view, presentation)
  }, [presentation])

  useImperativeHandle(ref, () => ({
    focus() {
      viewRef.current?.focus()
    },
    selectAllBlocks() {
      const view = viewRef.current
      if (!view || !selectEveryBlock(view.state, view.dispatch)) return false
      view.focus()
      return true
    },
    getMarkdown() {
      return viewRef.current ? serializeMarkdown(viewRef.current.state.doc) : contentRef.current
    },
    markClean(nextMarkdown: string) {
      contentRef.current = nextMarkdown
    },
    activeDocumentKey() {
      return activeDocumentKeyRef.current
    },
    documentRevision() {
      return documentRevisionRef.current
    },
    prependTitleContent(text: string, expectedDocumentKey: string) {
      const view = viewRef.current
      if (!view || activeDocumentKeyRef.current !== expectedDocumentKey) return false

      const paragraph = schema.nodes.paragraph.create(
        null,
        text ? schema.text(text) : undefined
      )
      const onlyEmptyParagraph =
        view.state.doc.childCount === 1 &&
        view.state.doc.firstChild?.type === schema.nodes.paragraph &&
        view.state.doc.firstChild.content.size === 0
      const originalDoc = view.state.doc
      let transaction = onlyEmptyParagraph
        ? view.state.tr.replaceWith(0, view.state.doc.content.size, paragraph)
        : view.state.tr.insert(0, paragraph)
      transaction = transaction.setSelection(TextSelection.create(transaction.doc, 1))
      transaction = transaction.setMeta("addToHistory", false)
      view.dispatch(transaction.scrollIntoView())
      titleContentUndoRef.current = {
        documentKey: expectedDocumentKey,
        text,
        originalDoc,
        doc: view.state.doc
      }
      view.focus()
      return true
    },
    canUndoTitleContent(text: string, expectedDocumentKey: string) {
      const view = viewRef.current
      const first = view?.state.doc.firstChild
      const titleUndo = titleContentUndoRef.current
      return Boolean(
        view &&
        activeDocumentKeyRef.current === expectedDocumentKey &&
        titleUndo?.documentKey === expectedDocumentKey &&
        titleUndo.text === text &&
        view.state.doc.eq(titleUndo.doc) &&
        first?.type === schema.nodes.paragraph &&
        first.textContent === text
      )
    },
    undoTitleContent(text: string, expectedDocumentKey: string) {
      const view = viewRef.current
      const first = view?.state.doc.firstChild
      const titleUndo = titleContentUndoRef.current
      if (
        !view ||
        activeDocumentKeyRef.current !== expectedDocumentKey ||
        titleUndo?.documentKey !== expectedDocumentKey ||
        titleUndo.text !== text ||
        !view.state.doc.eq(titleUndo.doc) ||
        first?.type !== schema.nodes.paragraph ||
        first.textContent !== text
      ) return false

      let transaction = view.state.tr.replaceWith(
        0,
        view.state.doc.content.size,
        titleUndo.originalDoc.content
      )
      transaction = transaction
        .setSelection(TextSelection.near(transaction.doc.resolve(1)))
        .setMeta("addToHistory", false)
      titleContentUndoRef.current = null
      view.dispatch(transaction.scrollIntoView())
      view.focus()
      return true
    }
  }), [])

  // Handle external content changes (e.g., file changed outside app)
  useEffect(() => {
    if (!viewRef.current) return

    // Only update if content actually changed from external source
    if (markdown !== contentRef.current) {
      contentRef.current = markdown
      const doc = applyImagePresentationToDocument(
        restoreTableWidths(parseMarkdown(markdown, schema), tableWidthStorageKey(workspaceKey, documentKey)),
        presentation
      )
      const newState = EditorState.create({
        doc,
        plugins: viewRef.current.state.plugins
      })
      viewRef.current.updateState(newState)
    }
  }, [markdown])

  // Handle click on bottom padding area - focus or create last paragraph
  const handlePaddingClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (readOnly) return
    const view = viewRef.current
    if (!view) return

    // Only handle clicks directly on the padding div, not bubbled from editor
    if (e.target !== e.currentTarget) return

    const transaction = createDocumentEndClickTransaction(view.state)
    if (!transaction) return
    view.dispatch(transaction)
    view.focus()
  }, [readOnly])

  return (
    <div
      className={cn("prosemirror-editor-wrapper")}
      onClick={handlePaddingClick}
    >
      <div
        ref={editorRef}
        className={cn("prosemirror-editor")}
      />
      <BlockMoveDialog
        count={moveRequest?.blocks.length ?? 0}
        documents={documents}
        currentPath={documentKey}
        workspaceKey={workspaceKey}
        onMove={moveRequestedBlocks}
        onClose={closeBlockMove}
      />
      {findSession && (
        <FindReplacePanel
          view={findSession.view}
          state={findState}
          initialSearch={findSession.search}
          focusRequest={findSession.id}
          onClose={closeFindPanel}
        />
      )}
    </div>
  )
})
