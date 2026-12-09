// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EditorState } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import { parseMarkdown, serializeMarkdown } from "../markdown"
import { setMigratedEditorPlatform } from "../platform"
import { schema } from "../schema"
import {
  browserShowsPdfInline,
  fileNodeView,
  getFileName,
  pdfPreviewUrl,
  POINTER_GESTURE_ATTRIBUTE
} from "./fileNodeView"

const views: EditorView[] = []
let fetchMock: ReturnType<typeof vi.fn>

function headResponse(init: { status?: number; type?: string; length?: string | null } = {}): Response {
  const headers = new Headers()
  if (init.type !== undefined) headers.set("content-type", init.type)
  if (init.length !== null && init.length !== undefined) headers.set("content-length", init.length)
  return new Response(null, { status: init.status ?? 200, headers })
}

function setPdfViewer(enabled: boolean | undefined): void {
  Object.defineProperty(navigator, "pdfViewerEnabled", { configurable: true, value: enabled })
}

function mount(markdown: string): { view: EditorView; figure: () => HTMLElement } {
  return mountDoc(parseMarkdown(markdown, schema))
}

function mountDoc(doc: ReturnType<typeof parseMarkdown>): { view: EditorView; figure: () => HTMLElement } {
  const host = document.createElement("div")
  document.body.append(host)
  const view = new EditorView(host, {
    state: EditorState.create({ doc }),
    nodeViews: { file_embed: (node, editorView, getPos) => fileNodeView(node, editorView, getPos) }
  })
  views.push(view)
  return { view, figure: () => host.querySelector<HTMLElement>("figure.file-block")! }
}

async function settle(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function parts(figure: HTMLElement) {
  return {
    title: figure.querySelector(".file-card-title")?.textContent,
    meta: figure.querySelector(".file-card-meta")?.textContent,
    open: figure.querySelector<HTMLButtonElement>(".file-open-btn")!,
    frame: figure.querySelector<HTMLIFrameElement>("iframe.file-pdf-frame"),
    preview: figure.querySelector<HTMLElement>(".file-preview")!
  }
}

beforeEach(() => {
  setMigratedEditorPlatform({ databaseRefreshRevisions: {}, workspaceKey: "w", documentKey: "Notes/Page.md", documents: [] })
  fetchMock = vi.fn(async () => headResponse({ type: "application/pdf", length: "55591" }))
  vi.stubGlobal("fetch", fetchMock)
  setPdfViewer(true)
})

afterEach(() => {
  while (views.length) views.pop()!.destroy()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setPdfViewer(undefined)
})

describe("PDF preview helpers", () => {
  it("appends viewer parameters after any fragment the source already has", () => {
    expect(pdfPreviewUrl("/api/asset?path=a.pdf")).toBe("/api/asset?path=a.pdf#toolbar=0&navpanes=0&view=FitH")
    expect(pdfPreviewUrl("/api/asset?path=a.pdf#page=3")).toBe("/api/asset?path=a.pdf#page=3&toolbar=0&navpanes=0&view=FitH")
    expect(pdfPreviewUrl("/api/asset?path=a.pdf#")).toBe("/api/asset?path=a.pdf#toolbar=0&navpanes=0&view=FitH")
  })

  it("names the file without its folder, query or fragment", () => {
    expect(getFileName(".assets/Report (1).pdf#page=2")).toBe("Report (1).pdf")
    expect(getFileName("C:\\files\\scan.pdf")).toBe("scan.pdf")
  })

  it("treats only an explicit false pdfViewerEnabled as no inline viewer", () => {
    expect(browserShowsPdfInline({ pdfViewerEnabled: true })).toBe(true)
    expect(browserShowsPdfInline({})).toBe(true)
    expect(browserShowsPdfInline({ pdfViewerEnabled: false })).toBe(false)
  })
})

describe("file embed node view", () => {
  it("embeds a workspace PDF in a lazy frame of the browser's viewer without changing Markdown", async () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null)
    const { view, figure } = mount("![[.assets/report.pdf]]")
    expect(figure().dataset.state).toBe("loading")
    await settle()

    expect(fetchMock).toHaveBeenCalledWith("/api/asset?path=.assets%2Freport.pdf", { method: "HEAD", credentials: "same-origin" })
    const { title, meta, open, frame, preview } = parts(figure())
    expect(title).toBe("report.pdf")
    expect(meta).toBe("PDF · 54 KB")
    expect(figure().dataset).toMatchObject({ kind: "pdf", state: "ready" })
    expect(preview.hidden).toBe(false)
    expect(frame?.getAttribute("loading")).toBe("lazy")
    expect(frame?.getAttribute("src")).toBe("/api/asset?path=.assets%2Freport.pdf#toolbar=0&navpanes=0&view=FitH")
    expect(frame?.title).toBe("PDF preview: report.pdf")

    expect(open.disabled).toBe(false)
    open.click()
    expect(openSpy).toHaveBeenCalledWith("/api/asset?path=.assets%2Freport.pdf", "_blank", "noopener,noreferrer")
    expect(serializeMarkdown(view.state.doc)).toBe("![[.assets/report.pdf]]\n")
  })

  it("resolves page-relative sources and keeps a page fragment for the viewer", async () => {
    const { figure } = mount("![[files/scan.pdf#page=4]]")
    await settle()
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/asset?path=Notes%2Ffiles%2Fscan.pdf#page=4")
    expect(parts(figure()).frame?.getAttribute("src"))
      .toBe("/api/asset?path=Notes%2Ffiles%2Fscan.pdf#page=4&toolbar=0&navpanes=0&view=FitH")
    expect(parts(figure()).title).toBe("scan.pdf")
  })

  it("shows a compact card without a frame for a missing file", async () => {
    fetchMock.mockResolvedValueOnce(headResponse({ status: 400, type: "application/json" }))
    const { figure } = mount("![[.assets/gone.pdf]]")
    await settle()
    const { meta, open, frame, preview } = parts(figure())
    expect(meta).toBe("File not found")
    expect(open.disabled).toBe(true)
    expect(frame).toBeNull()
    expect(preview.hidden).toBe(true)
    expect(figure().dataset.state).toBe("missing")
  })

  it("keeps Open available when the file can't be checked", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"))
    const { figure } = mount("![[.assets/report.pdf]]")
    await settle()
    expect(parts(figure()).meta).toBe("Couldn't load file")
    expect(parts(figure()).open.disabled).toBe(false)
    expect(parts(figure()).frame).toBeNull()
  })

  it("falls back to the card where the browser can't show PDFs inline", async () => {
    setPdfViewer(false)
    const { figure } = mount("![[.assets/report.pdf]]")
    await settle()
    expect(parts(figure()).meta).toBe("PDF · 54 KB")
    expect(parts(figure()).open.disabled).toBe(false)
    expect(parts(figure()).frame).toBeNull()
  })

  it("previews only PDF content and never fetches other origins", async () => {
    fetchMock.mockResolvedValueOnce(headResponse({ type: "application/zip", length: "2048" }))
    const zip = mount("![[.assets/archive.zip]]")
    await settle()
    expect(parts(zip.figure()).meta).toBe("ZIP · 2.0 KB")
    expect(zip.figure().dataset.kind).toBe("file")
    expect(parts(zip.figure()).frame).toBeNull()

    fetchMock.mockClear()
    const remote = mountDoc(schema.node("doc", null, [
      schema.nodes.file_embed!.create({ src: "https://example.com/paper.pdf" })
    ]))
    await settle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(parts(remote.figure()).meta).toBe("PDF")
    expect(parts(remote.figure()).open.disabled).toBe(false)
    expect(parts(remote.figure()).frame).toBeNull()
  })

  it("ignores a stale check when the source changes", async () => {
    let resolveFirst!: (response: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveFirst = resolve }))
    const { view, figure } = mount("![[.assets/old.pdf]]")
    const tr = view.state.tr.setNodeMarkup(0, undefined, { src: ".assets/new.pdf" })
    view.updateState(view.state.apply(tr))
    await settle()
    resolveFirst(headResponse({ status: 400 }))
    await settle()
    expect(parts(figure()).title).toBe("new.pdf")
    expect(parts(figure()).meta).toBe("PDF · 54 KB")
    expect(parts(figure()).frame?.getAttribute("src")).toContain("new.pdf")
  })

  it("lets presses and drags in the app pass over preview frames while one is mounted", async () => {
    const root = document.documentElement
    const fire = (type: string) => window.dispatchEvent(new Event(type))
    const first = mount("![[.assets/report.pdf]]")
    const second = mount("![[.assets/other.pdf]]")
    await settle()

    fire("pointerdown")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(true)
    fire("pointerup")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(false)

    fire("dragenter")
    fire("dragenter")
    fire("dragleave")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(true)
    fire("drop")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(false)

    fire("dragstart")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(true)
    fire("dragend")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(false)

    first.view.destroy()
    views.splice(views.indexOf(first.view), 1)
    fire("pointerdown")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(true)
    fire("pointerup")

    second.view.destroy()
    views.splice(views.indexOf(second.view), 1)
    fire("pointerdown")
    expect(root.hasAttribute(POINTER_GESTURE_ATTRIBUTE)).toBe(false)
  })
})
