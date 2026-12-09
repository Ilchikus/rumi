import type { Node as PmNode } from "prosemirror-model"
import { Plugin, TextSelection } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import { collapsibleHeadingsKey, findSectionEnd } from "./collapsibleHeadings"

export const HEADING_NAVIGATION_EVENT = "rumi:heading-navigation"
export interface OutlineHeading { id: string; title: string; level: number; pos: number }

export function documentHeadings(doc: PmNode): OutlineHeading[] {
  const used = new Set<string>()
  const headings: OutlineHeading[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return
    const title = node.textContent.trim()
    const base = title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, "").replace(/\s/g, "-") || "section"
    let id = base
    let suffix = 0
    while (used.has(id)) id = `${base}-${++suffix}`
    used.add(id)
    headings.push({ id, title: title || "Untitled heading", level: node.attrs.level, pos })
  })
  return headings
}

export function navigateToHeading(view: EditorView, fragment: string): boolean {
  let id: string
  try { id = decodeURIComponent(fragment.replace(/^#/, "")) } catch { return false }
  const heading = documentHeadings(view.state.doc).find((item) => item.id === id)
  if (!heading) return false
  let tr = view.state.tr
  const collapsed = new Set(collapsibleHeadingsKey.getState(view.state)?.collapsed ?? [])
  for (const pos of collapsed) {
    const node = view.state.doc.nodeAt(pos)
    if (node && pos <= heading.pos && findSectionEnd(view.state.doc, pos, node.attrs.level) > heading.pos) collapsed.delete(pos)
  }
  tr = tr.setMeta(collapsibleHeadingsKey, { collapsed })
    .setSelection(TextSelection.create(tr.doc, heading.pos + 1))
    .setMeta("addToHistory", false)
  view.dispatch(tr)
  const dom = view.nodeDOM(heading.pos)
  if (dom instanceof HTMLElement) dom.scrollIntoView?.({ block: "start" })
  return true
}

/** A heading as shown in the page outline, without its document position. */
export interface DocumentOutlineEntry { id: string; title: string; level: number }

export interface DocumentOutlineOptions {
  /** Receives the live outline whenever its headings change, and null when the editor closes. */
  onHeadingsChange?: (headings: readonly DocumentOutlineEntry[] | null) => void
}

export function documentOutlinePlugin(options: DocumentOutlineOptions = {}): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        return DecorationSet.create(state.doc, documentHeadings(state.doc).map((heading) =>
          Decoration.node(heading.pos, heading.pos + state.doc.nodeAt(heading.pos)!.nodeSize, { id: heading.id, "data-heading-anchor": heading.id })
        ))
      }
    },
    view(view) {
      // Positions change on every keystroke above a heading; only report a new
      // outline when a heading's anchor, text or level changes.
      let previous = ""
      const publish = () => {
        if (!options.onHeadingsChange) return
        const headings = documentHeadings(view.state.doc).map(({ id, title, level }) => ({ id, title, level }))
        const signature = JSON.stringify(headings)
        if (signature === previous) return
        previous = signature
        options.onHeadingsChange(headings)
      }
      let frame: number | null = null
      const navigate = () => {
        if (frame !== null) cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = null
            if (window.location.hash) navigateToHeading(view, window.location.hash)
          })
        })
      }
      publish()
      navigate()
      // The app dispatches this once the routed page is on screen, including after
      // Back/Forward and manual fragment edits, so an editor being navigated away
      // from never jumps to a heading that belongs to the next page.
      window.addEventListener(HEADING_NAVIGATION_EVENT, navigate)
      return {
        update() { publish() },
        destroy() {
          if (frame !== null) cancelAnimationFrame(frame)
          window.removeEventListener(HEADING_NAVIGATION_EVENT, navigate)
          options.onHeadingsChange?.(null)
        }
      }
    }
  })
}
