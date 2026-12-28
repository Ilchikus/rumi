// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryDatabaseRequest, QueryDatabaseResult, WorkspaceNode } from "@rumi/contracts";
import { Sidebar, type SidebarSelection } from "./Sidebar";
import {
  EMPTY_SIDEBAR_DATABASE_DISPLAY,
  withSidebarDatabaseDisplay,
  type SidebarDatabaseDisplays
} from "./sidebarDatabaseDisplay";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const due: Record<string, string> = { A: "2026-03-01", B: "2026-01-01", C: "2026-02-01" };
const properties: QueryDatabaseResult["schema"]["properties"] = {
  due: { type: "date" },
  status: { type: "select", options: [{ name: "Open", color: "blue" }] }
};

function treeWith(names: string[]): WorkspaceNode {
  return {
    path: "", name: "Notes", kind: "workspace",
    children: [{
      path: "Tasks", name: "Tasks", kind: "database", companionPath: "Tasks/Tasks.db.md",
      children: names.map((name) => ({ path: `Tasks/${name}.md`, name: `${name}.md`, kind: "page" }))
    }, { path: "Last.md", name: "Last.md", kind: "page" }]
  };
}

let root: Root | null = null;
let container: HTMLDivElement;
let names: string[];
let queryDatabase: ReturnType<typeof vi.fn<(request: QueryDatabaseRequest) => Promise<QueryDatabaseResult>>>;
let displays: SidebarDatabaseDisplays;

function answer(request: QueryDatabaseRequest): QueryDatabaseResult {
  if (request.sorts?.some((sort) => sort.property === "gone")) throw new Error("Unknown property");
  const filtered = request.filters?.length ? names.filter((name) => name !== "A") : [...names];
  if (request.sorts?.length) filtered.sort((left, right) => (due[left] ?? "").localeCompare(due[right] ?? ""));
  return {
    databasePath: "Tasks", configPath: "Tasks/Tasks.db.md", schemaVersion: "1",
    schema: {
      type: "database", properties, unsupportedProperties: [], unsupportedViews: [],
      recordPage: { hiddenProperties: [] }, views: []
    },
    records: filtered.map((name) => ({
      path: `Tasks/${name}.md`, title: name, version: "1", frontmatter: { due: due[name], status: "Open" },
      createdAt: "2026-03-01T12:00:00.000Z", changedAt: "2026-04-02T12:00:00.000Z"
    }))
  };
}

beforeEach(() => {
  localStorage.clear();
  names = ["A", "B", "C"];
  queryDatabase = vi.fn(async (request) => answer(request));
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  root = null;
});

let setTree: (tree: WorkspaceNode) => void;

async function render(initial: SidebarDatabaseDisplays, selected: string | null = null): Promise<void> {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const api = { queryDatabase };
  const refreshRevisions = {};
  const selection: SidebarSelection | null = selected
    ? { nodePath: selected, openPath: selected, kind: "page" }
    : null;

  function Harness() {
    const [currentDisplays, setDisplays] = useState(initial);
    const [tree, updateTree] = useState(() => treeWith(names));
    setTree = updateTree;
    displays = currentDisplays;
    const nothing = () => undefined;
    const done = async () => undefined;
    return createElement(Sidebar, {
      workspaceName: "Notes", workspaceKey: "/notes", tree, selection,
      trashCount: 0, trashOpen: false, mediaOpen: false, settingsOpen: false,
      createTarget: null, onCreateTargetChange: nothing, onPrefetchNode: nothing, onOpenNode: nothing,
      onCreatePage: done, onCreateFolder: done, onCreateDatabase: done, onCreateDefault: done,
      onCopyNode: nothing, onRenameNode: async () => true, onRequestRenameNode: nothing,
      onMoveNode: nothing, onConvertNode: nothing, pinnedPaths: [], onPinnedChange: nothing,
      onSeeRevisions: nothing, onChangeIcon: nothing, onDeleteNode: async () => true,
      onOpenSettings: nothing, onOpenMedia: nothing, onOpenTrash: nothing,
      settingsShortcut: "", trashShortcut: "", api,
      databaseDisplays: currentDisplays, databaseRefreshRevisions: refreshRevisions,
      onDatabaseDisplayChange: (path, display) =>
        setDisplays((current) => withSidebarDatabaseDisplay(current, path, display))
    });
  }
  await act(async () => {
    root!.render(createElement(Harness));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const rows = () => Array.from(container.querySelectorAll<HTMLElement>("[data-sidebar-node]"));
const titles = () => rows().map((row) =>
  row.querySelector('[aria-label^="Open "]')!.getAttribute("aria-label")!.slice(5));
const button = (label: string, scope: ParentNode = document) => Array.from(scope.querySelectorAll<HTMLElement>("button"))
  .find((candidate) => candidate.textContent?.startsWith(label) || candidate.getAttribute("aria-label") === label)!;
const click = (element: HTMLElement) => act(async () => {
  element.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
});
const display = (change: Partial<typeof EMPTY_SIDEBAR_DATABASE_DISPLAY>) => ({
  Tasks: { ...EMPTY_SIDEBAR_DATABASE_DISPLAY, ...change }
});

describe("databases in the sidebar", () => {
  it("asks nothing and keeps the tree order without settings", async () => {
    await render({});
    expect(titles()).toEqual(["Tasks", "A", "B", "C", "Last"]);
    expect(queryDatabase).not.toHaveBeenCalled();
  });

  it("sorts, filters, and labels items", async () => {
    await render(display({
      properties: ["due", "status"],
      sorts: [{ property: "due", direction: "desc" }],
      filters: [{ property: "status", operator: "equals", value: "Open" }]
    }));
    expect(titles()).toEqual(["Tasks", "B", "C", "Last"]);
    const labels = rows()[1]!.querySelector("[data-sidebar-item-labels]")!;
    expect(labels.textContent).toBe("2026-01-01Open");
    expect(labels.querySelector("[data-option-color='blue']")).not.toBeNull();
    expect(button("Sidebar filter of Tasks")).toBeTruthy();
    expect(queryDatabase).toHaveBeenCalledTimes(1);
  });

  it("asks again when the tree changes", async () => {
    await render(display({ sorts: [{ property: "due", direction: "asc" }] }));
    expect(titles()).toEqual(["Tasks", "B", "C", "A", "Last"]);
    names = ["B", "A"];
    await act(async () => setTree(treeWith(names)));
    await settle();
    expect(titles()).toEqual(["Tasks", "B", "A", "Last"]);
    expect(queryDatabase).toHaveBeenCalledTimes(2);
  });

  it("removes settings the database rejects", async () => {
    await render(display({
      properties: ["due"],
      sorts: [{ property: "gone", direction: "asc" }, { property: "due", direction: "asc" }]
    }));
    await settle();
    expect(displays).toEqual(display({ properties: ["due"], sorts: [{ property: "due", direction: "asc" }] }));
    expect(titles()).toEqual(["Tasks", "B", "C", "A", "Last"]);
  });

  it("lists fifty items at first and fifty more each time", async () => {
    names = Array.from({ length: 120 }, (_, index) => `P${index}`);
    await render({});
    expect(rows()).toHaveLength(52);
    expect(button("Show more").textContent).toBe("Show more70");
    await click(button("Show more"));
    expect(rows()).toHaveLength(102);
    await click(button("Show more"));
    expect(rows()).toHaveLength(122);
    expect(button("Show more")).toBeUndefined();
  });

  it("keeps the open item and its database stuck above everything after it", async () => {
    await render({}, "Tasks/B.md");
    const sticky = Array.from(container.querySelectorAll<HTMLElement>("[data-sidebar-sticky-footprint]"));
    expect(sticky.map((element) => [element.style.top, element.style.gridRow])).toEqual([
      ["0px", "1 / span 2"],
      ["32px", "3 / span 1"]
    ]);
    expect(sticky[1]!.querySelector('[data-sidebar-active-item="true"]')).not.toBeNull();
    // The rows below share the scope, so nothing releases the open item early.
    expect(rows().at(-1)!.style.gridRowStart).toBe("5");
    expect(sticky[0]!.parentElement).toBe(rows().at(-1)!.parentElement);
  });

  it("changes labels and sorts in the settings dialog", async () => {
    await render({});
    await act(async () => {
      rows()[0]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await settle();
    await click(Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent === "Sidebar display")!);
    await settle();
    const dialog = document.querySelector<HTMLElement>("[data-sidebar-database-display]")!;
    await click(Array.from(dialog.querySelectorAll<HTMLElement>("label")).find((label) => label.textContent === "status")!);
    await click(button("Add sort", dialog));
    await click(button("Ascending", dialog));
    expect(displays).toEqual(display({
      properties: ["status"], sorts: [{ property: "title", direction: "desc" }]
    }));
    await click(button("Reset", dialog));
    expect(displays).toEqual({});
  });
});
