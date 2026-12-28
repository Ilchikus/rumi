import type { Node as ProseMirrorNode } from "prosemirror-model"
import { describe, expect, it } from "vitest"
import { parseMarkdown, serializeMarkdown } from "./markdown"
import { schema } from "./schema"

type Item = [type: "bullet_item" | "task_item" | "numbered_item" | "paragraph", indent: number, text?: string]

function doc(...items: Item[]): ProseMirrorNode {
  return schema.nodes.doc!.create(null, items.map(([type, indent, text]) =>
    schema.nodes[type]!.create(type === "paragraph" ? null : { indent }, text ? schema.text(text) : undefined)
  ))
}

function outline(node: ProseMirrorNode): Item[] {
  const items: Item[] = []
  node.forEach((child) => items.push([
    child.type.name as Item[0],
    child.attrs.indent ?? 0,
    ...(child.textContent ? [child.textContent] as [string] : []) as []
  ]))
  return items
}

/** Save, reopen, save again: the file must be stable and the text complete. */
function reopen(source: ProseMirrorNode): Item[] {
  const saved = serializeMarkdown(source)
  const reopened = parseMarkdown(saved, schema)
  expect(serializeMarkdown(reopened)).toBe(saved)
  return outline(reopened)
}

describe("list items survive saving and reopening", () => {
  it.each(["bullet_item", "task_item", "numbered_item"] as const)(
    "keeps a %s indented two levels below the item above it",
    (type) => {
      expect(reopen(doc([type, 0, "a"], [type, 2, "b"], [type, 1, "c"], [type, 2, "d"]))).toEqual([
        [type, 0, "a"], [type, 1, "b"], [type, 1, "c"], [type, 2, "d"]
      ])
    }
  )

  it("keeps items whose parent was deleted", () => {
    expect(reopen(doc(["bullet_item", 1, "a"], ["bullet_item", 2, "b"], ["bullet_item", 1, "c"]))).toEqual([
      ["bullet_item", 0, "a"], ["bullet_item", 1, "b"], ["bullet_item", 0, "c"]
    ])
    expect(reopen(doc(["paragraph", 0, "intro"], ["task_item", 3, "a"]))).toEqual([
      ["paragraph", 0, "intro"], ["task_item", 0, "a"]
    ])
  })

  it("numbers items by the level they are saved at", () => {
    const source = doc(["numbered_item", 1, "a"], ["numbered_item", 0, "b"])
    expect(serializeMarkdown(source)).toBe("1. a\n2. b\n")
    expect(reopen(source)).toEqual([["numbered_item", 0, "a"], ["numbered_item", 0, "b"]])
  })

  it.each(["bullet_item", "numbered_item", "task_item"] as const)(
    "keeps the parent's text when an empty %s is nested under it",
    (type) => {
      expect(reopen(doc(["bullet_item", 0, "parent"], [type, 1], [type, 1, "next"]))).toEqual([
        ["bullet_item", 0, "parent"], [type, 1], [type, 1, "next"]
      ])
      expect(reopen(doc(["task_item", 0, "parent"], [type, 1]))).toEqual([
        ["task_item", 0, "parent"], [type, 1]
      ])
    }
  )

  it("keeps nested items below numbers of three and more digits", () => {
    const items = Array.from({ length: 101 }, (_, index): Item => ["numbered_item", 0, `n${index + 1}`])
    const reopened = reopen(doc(...items, ["bullet_item", 1, "child"]))
    expect(reopened.slice(-2)).toEqual([["numbered_item", 0, "n101"], ["bullet_item", 1, "child"]])
  })

  it("still reads an empty nested bullet written by earlier versions", () => {
    expect(outline(parseMarkdown("- parent\n    - \n", schema))).toEqual([
      ["bullet_item", 0, "parent"], ["bullet_item", 1]
    ])
  })

  it("leaves a real single-dash heading and code alone", () => {
    expect(parseMarkdown("Title\n-\n", schema).firstChild?.type.name).toBe("heading")
    expect(parseMarkdown("```\n- a\n    - \n```\n", schema).firstChild?.textContent).toBe("- a\n    - ")
  })

  it("keeps text the flat list model cannot nest", () => {
    const reopened = parseMarkdown("- a\n\n  second paragraph\n\n  ```js\n  code()\n  ```\n- # Heading item\n", schema)
    expect(outline(reopened)).toEqual([
      ["bullet_item", 0, "a"],
      ["paragraph", 0, "second paragraph"],
      ["code_block", 0, "code()"],
      ["bullet_item", 0, "Heading item"]
    ])
  })
})
