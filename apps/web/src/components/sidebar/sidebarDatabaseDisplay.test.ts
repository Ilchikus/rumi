import { describe, expect, it } from "vitest";
import type { DatabaseRecord, WorkspaceNode } from "@rumi/contracts";
import {
  EMPTY_SIDEBAR_DATABASE_DISPLAY,
  fittingSidebarDatabaseDisplay,
  readSidebarDatabaseDisplays,
  replaceSidebarDatabasePath,
  sidebarDatabaseChildren,
  sidebarDatabaseDisplaysStorageKey,
  sidebarPropertyLabels,
  withSidebarDatabaseDisplay,
  writeSidebarDatabaseDisplays,
  type SidebarDatabaseDisplay
} from "./sidebarDatabaseDisplay";

const page = (name: string): WorkspaceNode => ({ path: `Tasks/${name}.md`, name: `${name}.md`, kind: "page" });
const record = (name: string, frontmatter: DatabaseRecord["frontmatter"] = {}): DatabaseRecord => ({
  path: `Tasks/${name}.md`, title: name, frontmatter, version: "1",
  createdAt: "2026-03-01T12:00:00.000Z", changedAt: "2026-04-02T12:00:00.000Z"
});
const display = (change: Partial<SidebarDatabaseDisplay>): SidebarDatabaseDisplay => ({
  ...EMPTY_SIDEBAR_DATABASE_DISPLAY, ...change
});
const names = (nodes: readonly WorkspaceNode[]) => nodes.map((node) => node.name.replace(/\.md$/u, ""));
const byDate = display({ sorts: [{ property: "due", direction: "asc" }] });
const onlyOpen = display({ filters: [{ property: "status", operator: "equals", value: "Open" }] });

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value)
  };
}

describe("stored sidebar display", () => {
  it("is kept for each workspace and forgets databases without settings", () => {
    const storage = memoryStorage();
    const displays = withSidebarDatabaseDisplay(withSidebarDatabaseDisplay({}, "Tasks", byDate), "Notes", onlyOpen);
    writeSidebarDatabaseDisplays(storage, "/a", displays);
    expect(readSidebarDatabaseDisplays(storage, "/a")).toEqual(displays);
    expect(readSidebarDatabaseDisplays(storage, "/b")).toEqual({});
    expect(withSidebarDatabaseDisplay(displays, "Tasks", EMPTY_SIDEBAR_DATABASE_DISPLAY)).toEqual({ Notes: onlyOpen });
  });

  it("survives damaged values and blocked storage", () => {
    const storage = memoryStorage();
    const key = sidebarDatabaseDisplaysStorageKey("/a");
    for (const value of ["{", "[]", "null", '{"Tasks":3}', '{"Tasks":{"properties":[1],"sorts":[{"property":"a"}],"filters":[{}]}}']) {
      storage.setItem(key, value);
      expect(readSidebarDatabaseDisplays(storage, "/a")).toEqual({});
    }
    const blocked = { getItem: () => { throw new Error(); }, setItem: () => { throw new Error(); } };
    expect(readSidebarDatabaseDisplays(blocked, "/a")).toEqual({});
    expect(() => writeSidebarDatabaseDisplays(blocked, "/a", { Tasks: byDate })).not.toThrow();
  });

  it("follows renamed databases and folders, but not similar names", () => {
    const displays = { "Work/Tasks": byDate, "Work 2/Tasks": onlyOpen };
    expect(replaceSidebarDatabasePath(displays, "Work", "Archive/Work")).toEqual({
      "Archive/Work/Tasks": byDate, "Work 2/Tasks": onlyOpen
    });
  });

  it("drops what the database no longer has", () => {
    const properties = { status: { type: "select" as const, options: [{ name: "Open" }] }, due: { type: "date" as const } };
    expect(fittingSidebarDatabaseDisplay(onlyOpen, properties)).toBe(onlyOpen);
    expect(fittingSidebarDatabaseDisplay(display({
      properties: ["due", "gone"],
      sorts: [{ property: "gone", direction: "asc" }, { property: "title", direction: "desc" }],
      filters: [{ filters: [{ property: "status", operator: "equals", value: "Removed" }] }]
    }), properties)).toEqual(display({ properties: ["due"], sorts: [{ property: "title", direction: "desc" }] }));
  });
});

describe("sidebarDatabaseChildren", () => {
  const folder: WorkspaceNode = { path: "Tasks/Files", name: "Files", kind: "folder", children: [] };
  const children = [page("A"), folder, page("B"), page("C")];

  it("sorts items below the folders and lists new ones last", () => {
    const result = sidebarDatabaseChildren(children, byDate, [record("C"), record("A")], 50, null);
    expect(names(result.nodes)).toEqual(["Files", "C", "A", "B"]);
    expect(result.hiddenCount).toBe(0);
  });

  it("filters items in place and keeps folders and the open item", () => {
    expect(names(sidebarDatabaseChildren(children, onlyOpen, [record("B")], 50, null).nodes)).toEqual(["Files", "B"]);
    expect(names(sidebarDatabaseChildren(children, onlyOpen, [record("B")], 50, "Tasks/C.md").nodes))
      .toEqual(["Files", "B", "C"]);
  });

  it("limits items, counts the rest, and keeps the open item", () => {
    const many = Array.from({ length: 120 }, (_, index) => page(`P${index}`));
    const first = sidebarDatabaseChildren(many, undefined, undefined, 50, null);
    expect(first.nodes).toHaveLength(50);
    expect(first.hiddenCount).toBe(70);
    const open = sidebarDatabaseChildren(many, undefined, undefined, 50, "Tasks/P99.md");
    expect(names(open.nodes).at(-1)).toBe("P99");
    expect(open.hiddenCount).toBe(69);
    expect(sidebarDatabaseChildren(many, undefined, undefined, 150, null).hiddenCount).toBe(0);
  });

  it("lists everything until the database has answered", () => {
    expect(names(sidebarDatabaseChildren(children, onlyOpen, undefined, 50, null).nodes)).toEqual(["A", "Files", "B", "C"]);
  });
});

describe("sidebarPropertyLabels", () => {
  it("shows values in the chosen order and skips empty ones", () => {
    const properties = {
      tags: { type: "multi-select" as const }, done: { type: "checkbox" as const },
      due: { type: "date" as const }, count: { type: "number" as const }, note: { type: "text" as const }
    };
    expect(sidebarPropertyLabels(
      record("A", { tags: ["x", "y"], due: "2026-12-28", count: 0, note: " " }),
      display({ properties: ["done", "tags", "count", "note", "due", "gone"] }),
      properties
    )).toEqual([
      { property: "done", type: "checkbox", values: [], checked: false },
      { property: "tags", type: "multi-select", values: ["x", "y"] },
      { property: "count", type: "number", values: ["0"] },
      { property: "due", type: "date", values: ["2026-12-28"] }
    ]);
  });
});

describe("file times in the sidebar", () => {
  const settings = display({
    properties: ["file.changed"],
    sorts: [{ property: "file.created", direction: "desc" }],
    filters: [{ property: "file.changed", operator: "greater-than", value: "2026-01-01" }]
  });

  it("fit every database", () => {
    expect(fittingSidebarDatabaseDisplay(settings, {})).toBe(settings);
  });

  it("are labels with the day, and the exact time as detail", () => {
    const [label] = sidebarPropertyLabels(record("A"), settings, {});
    expect(label).toMatchObject({ property: "file.changed", type: "date" });
    expect(label!.values[0]).toContain("2026");
    expect(label!.detail).toContain(label!.values[0]);
    expect(label!.detail!.length).toBeGreaterThan(label!.values[0]!.length);
  });
});
