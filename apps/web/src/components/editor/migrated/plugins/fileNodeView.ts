import type { Node as PmNode } from "prosemirror-model"
import type { EditorView, NodeView } from "prosemirror-view"
import { formatAssetSize } from "../../../../lib/mediaAssets"
import { workspaceAssetUrl } from "../platform"

const FILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 256 256" fill="currentColor"><path d="M213.66,82.34l-44-44A8,8,0,0,0,164,36H72A20,20,0,0,0,52,56V200a20,20,0,0,0,20,20H184a20,20,0,0,0,20-20V88A8,8,0,0,0,213.66,82.34ZM172,63.31,188.69,80H172ZM188,200a4,4,0,0,1-4,4H72a4,4,0,0,1-4-4V56a4,4,0,0,1,4-4h84V88a8,8,0,0,0,8,8h24Z"></path></svg>`
const PDF_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 256 256" fill="currentColor"><path d="M224,152a8,8,0,0,1-8,8H192v16h16a8,8,0,0,1,0,16H192v16a8,8,0,0,1-16,0V152a8,8,0,0,1,8-8h32A8,8,0,0,1,224,152ZM92,172a28,28,0,0,1-28,28H56v8a8,8,0,0,1-16,0V152a8,8,0,0,1,8-8H64A28,28,0,0,1,92,172Zm-16,0a12,12,0,0,0-12-12H56v24h8A12,12,0,0,0,76,172Zm88,8a36,36,0,0,1-36,36H112a8,8,0,0,1-8-8V152a8,8,0,0,1,8-8h16A36,36,0,0,1,164,180Zm-16,0a20,20,0,0,0-20-20h-8v40h8A20,20,0,0,0,148,180ZM40,112V40A16,16,0,0,1,56,24h96a8,8,0,0,1,5.66,2.34l56,56A8,8,0,0,1,216,88v24a8,8,0,0,1-16,0V96H152a8,8,0,0,1-8-8V40H56v72a8,8,0,0,1-16,0ZM160,80h28.69L160,51.31Z"></path></svg>`
const OPEN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M216,104v96a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V56A16,16,0,0,1,56,40h96a8,8,0,0,1,0,16H56V200H200V104a8,8,0,0,1,16,0Zm-35.31-69.66-64,64a8,8,0,0,0,11.31,11.32L192,45.66V80a8,8,0,0,0,16,0V26.34A8,8,0,0,0,200,18.34H146a8,8,0,0,0,0,16h34.34Z"></path></svg>`

/**
 * Open parameters for the browser's own PDF viewer: fit the page width and
 * hide the toolbar and sidebar, since the card header already names the file
 * and opens it in full. Viewers ignore parameters they do not support.
 */
export const PDF_PREVIEW_PARAMS = "toolbar=0&navpanes=0&view=FitH"

export function getFileName(src: string): string {
  const normalized = src.replace(/\\/g, "/").replace(/[?#].*$/u, "")
  return normalized.split("/").pop() || src
}

function getFileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf(".")
  return dotIndex === -1 ? "" : fileName.slice(dotIndex + 1).toLowerCase()
}

/** The preview frame URL: the asset URL plus viewer parameters, after any fragment it already has (`#page=3`). */
export function pdfPreviewUrl(assetUrl: string): string {
  const hashIndex = assetUrl.indexOf("#")
  if (hashIndex < 0) return `${assetUrl}#${PDF_PREVIEW_PARAMS}`
  return hashIndex === assetUrl.length - 1
    ? `${assetUrl}${PDF_PREVIEW_PARAMS}`
    : `${assetUrl}&${PDF_PREVIEW_PARAMS}`
}

/**
 * Whether the browser shows PDFs inline. `pdfViewerEnabled` is false where
 * PDFs only download, such as Android Chrome; older browsers without the flag
 * are desktop browsers with a viewer.
 */
export function browserShowsPdfInline(
  nav: { pdfViewerEnabled?: boolean } | undefined = typeof navigator === "undefined" ? undefined : navigator
): boolean {
  return nav !== undefined && nav.pdfViewerEnabled !== false
}

// ── Pointer gestures across preview frames ──
//
// A PDF preview is a separate document, so while the pointer is over it the
// editor receives no mouse or drag events. During any press or drag in the app
// (block drags, marquee selection, text selection, files dragged in from the
// desktop) the root carries this attribute and CSS turns the frames' pointer
// events off, so the gesture carries on across the preview.

export const POINTER_GESTURE_ATTRIBUTE = "data-rumi-pointer-gesture"

let gestureGuardUsers = 0
let pointerPressed = false
let dragDepth = 0
let dragStarted = false

function syncPointerGesture(): void {
  document.documentElement.toggleAttribute(
    POINTER_GESTURE_ATTRIBUTE,
    pointerPressed || dragStarted || dragDepth > 0
  )
}

function resetPointerGesture(): void {
  pointerPressed = false
  dragDepth = 0
  dragStarted = false
  syncPointerGesture()
}

const onPointerDown = () => { pointerPressed = true; syncPointerGesture() }
const onPointerUp = () => { pointerPressed = false; syncPointerGesture() }
const onDragStart = () => { dragStarted = true; syncPointerGesture() }
const onDragEnter = () => { dragDepth += 1; syncPointerGesture() }
const onDragLeave = () => { dragDepth = Math.max(0, dragDepth - 1); syncPointerGesture() }

const GESTURE_LISTENERS: ReadonlyArray<readonly [string, () => void]> = [
  ["pointerdown", onPointerDown],
  ["pointerup", onPointerUp],
  ["pointercancel", onPointerUp],
  ["dragstart", onDragStart],
  ["dragenter", onDragEnter],
  ["dragleave", onDragLeave],
  ["drop", resetPointerGesture],
  ["dragend", resetPointerGesture],
  ["blur", resetPointerGesture]
]

function retainPointerGestureGuard(): () => void {
  if (gestureGuardUsers === 0) {
    for (const [type, listener] of GESTURE_LISTENERS) window.addEventListener(type, listener, true)
  }
  gestureGuardUsers += 1
  let released = false
  return () => {
    if (released) return
    released = true
    gestureGuardUsers -= 1
    if (gestureGuardUsers > 0) return
    for (const [type, listener] of GESTURE_LISTENERS) window.removeEventListener(type, listener, true)
    resetPointerGesture()
  }
}

// ── Node view ──

type FileLoadState = "empty" | "loading" | "ready" | "missing" | "error"

export function fileNodeView(
  node: PmNode,
  _view: EditorView,
  _getPos: () => number | undefined
): NodeView {
  let loadVersion = 0
  let currentSrc = String(node.attrs.src ?? "")
  let currentAssetUrl = ""
  let releaseGestureGuard: (() => void) | null = null

  const dom = document.createElement("figure")
  dom.className = "file-block"

  const card = document.createElement("div")
  card.className = "file-card"
  dom.appendChild(card)

  const header = document.createElement("div")
  header.className = "file-card-header"
  card.appendChild(header)

  const icon = document.createElement("span")
  icon.className = "file-card-icon"
  icon.setAttribute("aria-hidden", "true")
  header.appendChild(icon)

  const info = document.createElement("div")
  info.className = "file-card-info"
  header.appendChild(info)

  const title = document.createElement("span")
  title.className = "file-card-title"
  info.appendChild(title)

  const meta = document.createElement("span")
  meta.className = "file-card-meta"
  info.appendChild(meta)

  const openButton = document.createElement("button")
  openButton.type = "button"
  openButton.className = "file-open-btn"
  openButton.contentEditable = "false"
  openButton.innerHTML = `${OPEN_SVG}<span>Open</span>`
  openButton.disabled = true
  header.appendChild(openButton)

  const preview = document.createElement("div")
  preview.className = "file-preview"
  preview.hidden = true
  card.appendChild(preview)

  const setState = (state: FileLoadState) => {
    dom.dataset.state = state
  }

  const hidePreview = () => {
    preview.replaceChildren()
    preview.hidden = true
    releaseGestureGuard?.()
    releaseGestureGuard = null
  }

  const showPdfPreview = (assetUrl: string, fileName: string) => {
    const frame = document.createElement("iframe")
    frame.className = "file-pdf-frame"
    frame.title = `PDF preview: ${fileName}`
    // `loading` must be set before `src` for the browser to defer the load.
    frame.setAttribute("loading", "lazy")
    frame.src = pdfPreviewUrl(assetUrl)
    preview.replaceChildren(frame)
    preview.hidden = false
    releaseGestureGuard ??= retainPointerGestureGuard()
  }

  const loadPreview = async (src: string) => {
    const requestVersion = ++loadVersion
    currentSrc = src
    currentAssetUrl = ""
    openButton.disabled = true
    hidePreview()

    const trimmed = src.trim()
    const fileName = getFileName(trimmed)
    const extension = getFileExtension(fileName)
    const label = extension.toUpperCase() || "FILE"
    const isPdf = extension === "pdf"
    title.textContent = fileName || "File"
    icon.innerHTML = isPdf ? PDF_SVG : FILE_SVG
    dom.dataset.kind = isPdf ? "pdf" : "file"

    if (!trimmed) {
      meta.textContent = "No file selected"
      setState("empty")
      return
    }

    currentAssetUrl = workspaceAssetUrl(trimmed)
    openButton.disabled = false
    meta.textContent = label

    // Only workspace assets are previewed: other origins are neither fetchable
    // nor allowed in frames by the app's content security policy.
    if (!currentAssetUrl.startsWith("/api/asset?")) {
      setState("ready")
      return
    }

    setState("loading")
    let response: Response | null = null
    try {
      response = await fetch(currentAssetUrl, { method: "HEAD", credentials: "same-origin" })
    } catch {
      response = null
    }
    if (requestVersion !== loadVersion) return

    if (!response?.ok) {
      const missing = response !== null && (response.status === 400 || response.status === 404)
      meta.textContent = missing ? "File not found" : "Couldn't load file"
      openButton.disabled = missing
      setState(missing ? "missing" : "error")
      return
    }

    const contentType = response.headers.get("content-type") ?? ""
    const lengthHeader = response.headers.get("content-length")
    const size = lengthHeader === null ? Number.NaN : Number(lengthHeader)
    meta.textContent = Number.isFinite(size) ? `${label} · ${formatAssetSize(size)}` : label
    setState("ready")

    if (contentType.toLowerCase().startsWith("application/pdf") && browserShowsPdfInline()) {
      showPdfPreview(currentAssetUrl, fileName)
    }
  }

  openButton.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (!currentAssetUrl) return
    window.open(currentAssetUrl, "_blank", "noopener,noreferrer")
  })

  void loadPreview(currentSrc)

  return {
    dom,
    stopEvent(event) {
      return openButton.contains(event.target as Node)
    },
    ignoreMutation() {
      return true
    },
    update(updatedNode) {
      if (updatedNode.type.name !== "file_embed") return false

      if (updatedNode.attrs.src !== currentSrc) {
        void loadPreview(String(updatedNode.attrs.src ?? ""))
      }

      return true
    },
    destroy() {
      loadVersion += 1
      releaseGestureGuard?.()
      releaseGestureGuard = null
    },
  }
}
