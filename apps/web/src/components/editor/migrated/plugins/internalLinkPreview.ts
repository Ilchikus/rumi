import type { WorkspaceNode } from "@rumi/contracts"
import type { Node as PmNode } from "prosemirror-model"
import { Plugin } from "prosemirror-state"
import { resolveWorkspaceDocumentLink } from "../../../../lib/workspaceDocumentLink"
import { migratedEditorPlatform, type MigratedEditorPlatform } from "../platform"
import { parseMarkdown } from "../markdown"
import { schema } from "../schema"
import { findSectionEnd } from "./collapsibleHeadings"
import { documentHeadings } from "./documentOutline"

/** The page a link previews. Same-page `#heading` links preview the live document instead. */
export function previewDocumentPath(href: string, platform: MigratedEditorPlatform): string | null {
  if (href.startsWith("#")) return null
  const home = platform.documents.find((document) => document.kind === "workspace")
  const tree: WorkspaceNode = {
    name: home?.title ?? "Workspace", path: "", kind: "workspace",
    ...(home ? { companionPath: home.path } : {}),
    children: platform.documents.filter((document) => document.kind !== "workspace").map((document) => ({
      path: document.nodePath, name: document.title, kind: document.kind,
      companionPath: document.path
    }))
  }
  const node = resolveWorkspaceDocumentLink(tree, href, platform.documentKey)
  return node?.companionPath ?? (node?.kind === "page" ? node.path : null)
}

/** The decoded heading anchor of a link destination, such as `second-section` in `Page.md#second-section`. */
export function previewFragment(href: string): string | null {
  const hashIndex = href.indexOf("#")
  if (hashIndex === -1) return null
  try {
    return decodeURIComponent(href.slice(hashIndex + 1)) || null
  } catch {
    return null
  }
}

export interface PagePreviewContent {
  /** The linked heading's text when the anchor matches a heading on the page. */
  heading: string | null
  excerpt: string
}

/**
 * A plain excerpt of a page. When the link names a heading that exists, the excerpt is that
 * heading's section (its subsections included) instead of the start of the page.
 */
export function pagePreviewContent(markdown: string, fragment: string | null = null): PagePreviewContent {
  if (fragment) {
    // Anchors depend on every earlier heading, so the whole page is parsed.
    const section = sectionPreviewContent(parseMarkdown(markdown, schema), fragment)
    if (section) return section
  }
  const doc = parseMarkdown(markdown.slice(0, 20000), schema)
  return { heading: null, excerpt: plainExcerpt(doc, 0, doc.content.size) }
}

/** The preview of the heading section an anchor names, or null when no heading has that anchor. */
export function sectionPreviewContent(doc: PmNode, fragment: string): PagePreviewContent | null {
  const heading = documentHeadings(doc).find((item) => item.id === fragment)
  if (!heading) return null
  const sectionStart = heading.pos + doc.nodeAt(heading.pos)!.nodeSize
  return { heading: heading.title, excerpt: plainExcerpt(doc, sectionStart, findSectionEnd(doc, heading.pos, heading.level)) }
}

function plainExcerpt(doc: PmNode, from: number, to: number): string {
  if (to <= from) return ""
  return doc.textBetween(from, to, " ").replace(/\s+/g, " ").trim().slice(0, 280)
}

export function internalLinkPreviewPlugin(): Plugin {
  return new Plugin({
    view(view) {
      const card = document.createElement("aside")
      card.className = "rumi-link-preview"
      card.setAttribute("role", "tooltip")
      card.id = `rumi-page-preview-${Math.random().toString(36).slice(2)}`
      card.hidden = true
      document.body.append(card)
      let timer: ReturnType<typeof setTimeout> | null = null
      let revision = 0
      let hovered: HTMLElement | null = null
      let contentVersion = view.state.doc
      const hide = () => {
        revision++
        if (timer) clearTimeout(timer)
        timer = null
        hovered?.removeAttribute("aria-describedby")
        hovered = null
        card.hidden = true
      }
      const render = (title: string, frontmatter: Record<string, unknown>, content: PagePreviewContent) => {
        card.replaceChildren()
        const heading = document.createElement("strong")
        heading.append(typeof frontmatter.title === "string" ? frontmatter.title : title)
        if (content.heading !== null) {
          const separator = document.createElement("span")
          separator.className = "rumi-link-preview-separator"
          separator.setAttribute("aria-hidden", "true")
          separator.textContent = " › "
          heading.append(separator, content.heading)
        }
        card.append(heading)
        const properties = Object.entries(frontmatter).filter(([key]) => key !== "icon" && key !== "title" && key !== "type" && key !== "properties" && key !== "views").slice(0, 5)
        if (properties.length) {
          const list = document.createElement("dl")
          for (const [key, value] of properties) {
            const name = document.createElement("dt")
            const text = document.createElement("dd")
            name.textContent = key
            text.textContent = (Array.isArray(value) ? value.join(", ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value ?? "")).slice(0, 120)
            list.append(name, text)
          }
          card.append(list)
        }
        const excerpt = document.createElement("p")
        excerpt.textContent = content.excerpt || (content.heading !== null ? "Empty section" : "Empty page")
        card.append(excerpt)
      }
      const show = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect()
        card.hidden = false
        card.style.left = `${Math.max(8, Math.min(window.innerWidth - card.offsetWidth - 8, rect.left))}px`
        card.style.top = `${Math.max(8, Math.min(window.innerHeight - card.offsetHeight - 8, rect.bottom + 8))}px`
        element.setAttribute("aria-describedby", card.id)
      }
      const hover = (event: Event) => {
        const element = event.target instanceof Element ? event.target.closest<HTMLElement>("a[href], [data-rumi-link-icon]") : null
        if (element === hovered) return
        hide()
        if (!element) return
        const href = element.getAttribute("href") ?? element.dataset.href ?? ""
        const platform = migratedEditorPlatform()
        const titleFor = (path: string) =>
          platform.documents.find((document) => document.path === path)?.title ?? path.split("/").at(-1)!.replace(/\.md$/, "")
        if (href.startsWith("#")) {
          // A heading on this page: preview the live document, unsaved edits included.
          const fragment = previewFragment(href)
          if (!fragment) return
          hovered = element
          const request = revision
          timer = setTimeout(() => {
            timer = null
            if (request !== revision || !element.isConnected) return
            const content = sectionPreviewContent(view.state.doc, fragment)
            if (!content) { hide(); return }
            const page = platform.documents.find((document) => document.path === platform.documentKey)
            render(page?.title ?? "This page", {}, content)
            show(element)
          }, 400)
          return
        }
        const path = previewDocumentPath(href, platform)
        if (!path || !platform.api) return
        hovered = element
        const request = revision
        timer = setTimeout(() => {
          timer = null
          void platform.api!.openPage(path).then((page) => {
            if (request !== revision || !element.isConnected) return
            render(titleFor(path), page.frontmatter, pagePreviewContent(page.markdownBody, previewFragment(href)))
            show(element)
          }).catch(() => { if (request === revision) hide() })
        }, 400)
      }
      const leave = () => hide()
      const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") hide() }
      view.dom.addEventListener("mouseover", hover)
      view.dom.addEventListener("focusin", hover)
      view.dom.addEventListener("mouseleave", leave)
      view.dom.addEventListener("focusout", leave)
      view.dom.addEventListener("pointerdown", leave)
      view.dom.addEventListener("keydown", keydown)
      window.addEventListener("scroll", leave, true)
      return {
        update() { if (view.state.doc !== contentVersion) { contentVersion = view.state.doc; hide() } },
        destroy() {
          hide()
          view.dom.removeEventListener("mouseover", hover)
          view.dom.removeEventListener("focusin", hover)
          view.dom.removeEventListener("mouseleave", leave)
          view.dom.removeEventListener("focusout", leave)
          view.dom.removeEventListener("pointerdown", leave)
          view.dom.removeEventListener("keydown", keydown)
          window.removeEventListener("scroll", leave, true)
          card.remove()
        }
      }
    }
  })
}
