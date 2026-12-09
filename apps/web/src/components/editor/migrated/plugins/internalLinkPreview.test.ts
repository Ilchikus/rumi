// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { EditorView } from "prosemirror-view"
import { EditorState } from "prosemirror-state"
import type { PageDocument } from "@rumi/contracts"
import type { RumiApiClient } from "@rumi/api-client"
import { parseMarkdown } from "../markdown"
import { schema } from "../schema"
import { setMigratedEditorPlatform, type MigratedEditorPlatform } from "../platform"
import { internalLinkPreviewPlugin, pagePreviewContent, previewDocumentPath, previewFragment } from "./internalLinkPreview"

const platform: MigratedEditorPlatform = {
  workspaceKey: "workspace", documentKey: "Notes/Start.md", databaseRefreshRevisions: {},
  documents: [
    { path: "Notes/Target.md", nodePath: "Notes/Target.md", title: "Target", kind: "page" },
    { path: "Target.md", nodePath: "Target.md", title: "Root target", kind: "page" }
  ]
}
const views: EditorView[] = []
afterEach(() => { views.forEach((view) => view.destroy()); views.length = 0; document.body.replaceChildren(); vi.useRealTimers(); setMigratedEditorPlatform({ ...platform, api: undefined }) })

it("resolves relative, root, and same-page links while excluding external destinations", () => {
  expect(previewDocumentPath("Target.md#section", platform)).toBe("Notes/Target.md")
  expect(previewDocumentPath("/Target.md", platform)).toBe("Target.md")
  expect(previewDocumentPath("#section", platform)).toBeNull()
  expect(previewDocumentPath("https://example.com", platform)).toBeNull()
  expect(previewDocumentPath("//example.com", platform)).toBeNull()
})
it("shows a plain excerpt with Markdown formatting removed", () => {
  expect(pagePreviewContent("# Title\n\n**Bold** [label](Target.md)\nnext line")).toEqual({ heading: null, excerpt: "Title Bold label next line" })
})
it("reads the decoded heading anchor from a link destination", () => {
  expect(previewFragment("Linked%20page.md#second-section")).toBe("second-section")
  expect(previewFragment("#%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82")).toBe("привет")
  expect(previewFragment("Target.md")).toBeNull()
  expect(previewFragment("Target.md#")).toBeNull()
  expect(previewFragment("#%oops")).toBeNull()
})
const sections = "Intro text\n\n## First\n\nfirst body\n\n## Second\n\n**second** body\n\n### Sub\n\nsub body\n\n## Third\n\nthird body\n\n## Third\n\nrepeated body\n\n## Empty\n\n## Last\n\nlast"
it("starts an anchored excerpt at the linked heading's section, including its subsections", () => {
  expect(pagePreviewContent(sections, "second")).toEqual({ heading: "Second", excerpt: "second body Sub sub body" })
  expect(pagePreviewContent(sections, "sub")).toEqual({ heading: "Sub", excerpt: "sub body" })
  expect(pagePreviewContent(sections, "third-1")).toEqual({ heading: "Third", excerpt: "repeated body" })
  expect(pagePreviewContent(sections, "empty")).toEqual({ heading: "Empty", excerpt: "" })
  expect(pagePreviewContent(sections, "missing")).toEqual({ heading: null, excerpt: pagePreviewContent(sections).excerpt })
  const late = `${"filler paragraph\n\n".repeat(2000)}## Late\n\nfound past the page excerpt limit`
  expect(pagePreviewContent(late, "late")).toEqual({ heading: "Late", excerpt: "found past the page excerpt limit" })
})
it("titles an anchored preview with the page and heading and shows that section", async () => {
  vi.useFakeTimers()
  const openPage = vi.fn(async () => ({ path: "Notes/Target.md", frontmatter: {}, markdownBody: sections }) as unknown as PageDocument)
  setMigratedEditorPlatform({ ...platform, api: { openPage } as unknown as RumiApiClient })
  const host = document.createElement("div"); document.body.append(host)
  const view = new EditorView(host, { state: EditorState.create({ doc: parseMarkdown("[One](Target.md#second) and [Two](Target.md#empty) and [Page](Target.md)", schema), plugins: [internalLinkPreviewPlugin()] }) })
  views.push(view)
  const card = () => document.querySelector<HTMLElement>(".rumi-link-preview")!
  const show = async (index: number) => {
    view.dom.dispatchEvent(new MouseEvent("mouseleave"))
    view.dom.querySelectorAll("a")[index]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
    await vi.advanceTimersByTimeAsync(400)
  }
  await show(0)
  expect(openPage).toHaveBeenLastCalledWith("Notes/Target.md")
  expect(card().querySelector("strong")?.textContent).toBe("Target › Second")
  expect(card().querySelector(".rumi-link-preview-separator")?.getAttribute("aria-hidden")).toBe("true")
  expect(card().querySelector("p")?.textContent).toBe("second body Sub sub body")
  await show(1)
  expect(card().querySelector("strong")?.textContent).toBe("Target › Empty")
  expect(card().querySelector("p")?.textContent).toBe("Empty section")
  await show(2)
  expect(card().querySelector("strong")?.textContent).toBe("Target")
  expect(card().querySelector("p")?.textContent).toMatch(/^Intro text First first body/)
})
it("previews a same-page heading from the live document without fetching", async () => {
  vi.useFakeTimers()
  const openPage = vi.fn()
  setMigratedEditorPlatform({
    ...platform,
    documents: [...platform.documents, { path: "Notes/Start.md", nodePath: "Notes/Start.md", title: "Start", kind: "page" }],
    api: { openPage } as unknown as RumiApiClient
  })
  const host = document.createElement("div"); document.body.append(host)
  const view = new EditorView(host, { state: EditorState.create({ doc: parseMarkdown("[Plan](#plan) [Gone](#gone)\n\n## Plan\n\nsaved text", schema), plugins: [internalLinkPreviewPlugin()] }) })
  views.push(view)
  // An unsaved edit in the section must show up in the card.
  const end = view.state.doc.content.size - 1
  view.dispatch(view.state.tr.insertText(" and unsaved text", end))
  const card = () => document.querySelector<HTMLElement>(".rumi-link-preview")!
  const links = view.dom.querySelectorAll("a")
  links[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
  await vi.advanceTimersByTimeAsync(400)
  expect(openPage).not.toHaveBeenCalled()
  expect(card().hidden).toBe(false)
  expect(card().querySelector("strong")?.textContent).toBe("Start › Plan")
  expect(card().querySelector("p")?.textContent).toBe("saved text and unsaved text")

  view.dom.dispatchEvent(new MouseEvent("mouseleave"))
  links[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
  await vi.advanceTimersByTimeAsync(400)
  expect(card().hidden).toBe(true)

  setMigratedEditorPlatform({ ...platform, documentKey: "trash:abc", api: { openPage } as unknown as RumiApiClient })
  view.dom.dispatchEvent(new MouseEvent("mouseleave"))
  links[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
  await vi.advanceTimersByTimeAsync(400)
  expect(openPage).not.toHaveBeenCalled()
  expect(card().querySelector("strong")?.textContent).toBe("This page › Plan")
})

it("waits for hover, renders title/properties/content safely and discards obsolete responses", async () => {
  vi.useFakeTimers()
  let resolve!: (page: PageDocument) => void
  const openPage = vi.fn(() => new Promise<PageDocument>((done) => { resolve = done }))
  setMigratedEditorPlatform({ ...platform, api: { openPage } as unknown as RumiApiClient })
  const host = document.createElement("div"); document.body.append(host)
  const view = new EditorView(host, { state: EditorState.create({ doc: parseMarkdown("[Read](Target.md)", schema), plugins: [internalLinkPreviewPlugin()] }) })
  views.push(view)
  const link = view.dom.querySelector("a")!
  link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
  await vi.advanceTimersByTimeAsync(399)
  expect(openPage).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(openPage).toHaveBeenCalledWith("Notes/Target.md")
  resolve({ path: "Notes/Target.md", frontmatter: { title: "<script>Title</script>", status: "Ready" }, markdownBody: "**Excerpt** body" } as unknown as PageDocument)
  await Promise.resolve()
  const card = document.querySelector<HTMLElement>(".rumi-link-preview")!
  expect(card.hidden).toBe(false)
  expect(card.textContent).toContain("<script>Title</script>")
  expect(card.querySelector("script")).toBeNull()
  expect(card.textContent).toContain("statusReady")
  expect(card.textContent).toContain("Excerpt body")
  expect(link.getAttribute("aria-describedby")).toBe(card.id)
  view.dom.dispatchEvent(new MouseEvent("mouseleave"))
  expect(card.hidden).toBe(true)
  link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
  await vi.advanceTimersByTimeAsync(400)
  view.dom.dispatchEvent(new MouseEvent("mouseleave"))
  resolve({ path: "Notes/Target.md", frontmatter: {}, markdownBody: "Stale" } as unknown as PageDocument)
  await Promise.resolve()
  expect(card.hidden).toBe(true)
})
