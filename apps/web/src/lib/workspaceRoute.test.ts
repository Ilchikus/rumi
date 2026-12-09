import { describe, expect, it } from "vitest";
import type { WorkspaceNode } from "@rumi/contracts";
import {
  findWorkspaceNodeForRoute,
  parseWorkspaceRoute,
  reservedSystemRouteForName,
  reservedSystemRouteForNode,
  workspaceRouteKey,
  workspaceUrlForNode
} from "./workspaceRoute";

const tree: WorkspaceNode = {
  path: "",
  name: "Workspace",
  kind: "workspace",
  children: [
    { path: "My Page.md", name: "My Page.md", kind: "page" },
    { path: "My-Page.md", name: "My-Page.md", kind: "page" },
    { path: "My_Page.md", name: "My_Page.md", kind: "page" },
    { path: "Collision.md", name: "Collision.md", kind: "page" },
    {
      path: "Collision",
      name: "Collision",
      kind: "folder",
      companionPath: "Collision/Collision.index.md"
    },
    {
      path: "Project Files",
      name: "Project Files",
      kind: "folder",
      companionPath: "Project Files/Project Files.index.md",
      children: [
        { path: "Project Files/Résumé.md", name: "Résumé.md", kind: "page" }
      ]
    },
    {
      path: "Tasks",
      name: "Tasks",
      kind: "database",
      companionPath: "Tasks/Tasks.db.md",
      children: [
        { path: "Tasks/My Task.md", name: "My Task.md", kind: "page" }
      ]
    },
    {
      path: "trash",
      name: "trash",
      kind: "folder",
      companionPath: "trash/trash.index.md"
    },
    {
      path: "Project-Files",
      name: "Project-Files",
      kind: "folder",
      companionPath: "Project-Files/Project-Files.index.md",
      children: [
        { path: "Project-Files/Résumé.md", name: "Résumé.md", kind: "page" }
      ]
    },
    {
      path: "settings",
      name: "settings",
      kind: "folder",
      companionPath: "settings/settings.index.md"
    },
    {
      path: "uploads",
      name: "uploads",
      kind: "folder",
      companionPath: "uploads/uploads.index.md"
    },
    {
      path: "media",
      name: "media",
      kind: "folder",
      companionPath: "media/media.index.md"
    }
  ]
};

describe("workspace browser routes", () => {
  it("uses lowercase single-hyphen slugs without type prefixes or Markdown extensions", () => {
    expect(workspaceUrlForNode(tree.children![0]!, tree)).toBe("/my-page");
    expect(workspaceUrlForNode(tree.children![1]!, tree)).toBe("/my-page-2");
    expect(workspaceUrlForNode(tree.children![2]!, tree)).toBe("/my_page");
    expect(workspaceUrlForNode(tree.children![5]!, tree)).toBe("/project-files");
    expect(workspaceUrlForNode(tree.children![6]!, tree)).toBe("/tasks");
    expect(workspaceUrlForNode(tree.children![6]!.children![0]!, tree)).toBe("/tasks/my-task");
  });

  it("round-trips nested and Unicode page paths", () => {
    const node = tree.children![5]!.children![0]!;
    const url = workspaceUrlForNode(node, tree);
    const route = parseWorkspaceRoute(url);

    expect(url).toBe("/project-files/r%C3%A9sum%C3%A9");
    expect(route).toEqual({ view: "node", slugPath: "project-files/r%C3%A9sum%C3%A9" });
    expect(route && findWorkspaceNodeForRoute(tree, route)).toBe(node);
  });

  it("applies collision suffixes at the sibling level so nested URLs keep their parent", () => {
    const folder = tree.children![8]!;
    const page = folder.children![0]!;
    expect(workspaceUrlForNode(folder, tree)).toBe("/project-files-2");
    expect(workspaceUrlForNode(page, tree)).toBe("/project-files-2/r%C3%A9sum%C3%A9");
    expect(findWorkspaceNodeForRoute(tree, parseWorkspaceRoute("/project-files-2")!)).toBe(folder);
  });

  it("disambiguates a page from a same-named directory without exposing .md", () => {
    const page = tree.children![3]!;
    const folder = tree.children![4]!;
    expect(workspaceUrlForNode(folder, tree)).toBe("/collision");
    expect(workspaceUrlForNode(page, tree)).toBe("/collision-2");
    expect(findWorkspaceNodeForRoute(tree, parseWorkspaceRoute("/collision")!)).toBe(folder);
    expect(findWorkspaceNodeForRoute(tree, parseWorkspaceRoute("/collision-2")!)).toBe(page);
  });

  it("keeps application Trash distinct from a workspace item named trash", () => {
    const workspaceTrash = tree.children![7]!;
    expect(parseWorkspaceRoute("/trash")).toEqual({ view: "trash" });
    expect(workspaceUrlForNode(workspaceTrash, tree)).toBe("/trash-2");
    expect(workspaceUrlForNode(workspaceTrash)).toBe("/trash-2");
    const route = parseWorkspaceRoute("/trash-2");
    expect(route).toEqual({ view: "node", slugPath: "trash-2" });
    expect(route && findWorkspaceNodeForRoute(tree, route)).toBe(workspaceTrash);
  });

  it("keeps application Settings distinct from a workspace item named settings", () => {
    const workspaceSettings = tree.children![9]!;
    expect(parseWorkspaceRoute("/settings")).toEqual({ view: "settings" });
    expect(workspaceUrlForNode(workspaceSettings, tree)).toBe("/settings-2");
    expect(workspaceUrlForNode(workspaceSettings)).toBe("/settings-2");
    expect(reservedSystemRouteForNode(workspaceSettings)).toEqual({
      view: "settings",
      label: "Settings",
      url: "/settings"
    });
    const route = parseWorkspaceRoute("/settings-2");
    expect(route).toEqual({ view: "node", slugPath: "settings-2" });
    expect(route && findWorkspaceNodeForRoute(tree, route)).toBe(workspaceSettings);
    expect(reservedSystemRouteForName("", "Settings.md", "page")?.url).toBe("/settings");
    expect(reservedSystemRouteForName("Projects", "Settings", "folder")).toBeNull();
  });

  it("keeps application Uploads distinct from a workspace item named uploads", () => {
    const workspaceUploads = tree.children![10]!;
    expect(parseWorkspaceRoute("/uploads")).toEqual({ view: "uploads" });
    expect(parseWorkspaceRoute("/UPLOADS/")).toEqual({ view: "uploads" });
    expect(workspaceUrlForNode(workspaceUploads, tree)).toBe("/uploads-2");
    expect(workspaceUrlForNode(workspaceUploads)).toBe("/uploads-2");
    expect(reservedSystemRouteForNode(workspaceUploads)).toEqual({
      view: "uploads",
      label: "Uploads",
      url: "/uploads"
    });
    const route = parseWorkspaceRoute("/uploads-2");
    expect(route).toEqual({ view: "node", slugPath: "uploads-2" });
    expect(route && findWorkspaceNodeForRoute(tree, route)).toBe(workspaceUploads);
    expect(reservedSystemRouteForName("", "Uploads.md", "page")?.url).toBe("/uploads");
  });

  it("leaves media available as an ordinary workspace slug", () => {
    const workspaceMedia = tree.children![11]!;
    expect(parseWorkspaceRoute("/media")).toEqual({ view: "node", slugPath: "media" });
    expect(workspaceUrlForNode(workspaceMedia, tree)).toBe("/media");
    expect(workspaceUrlForNode(workspaceMedia)).toBe("/media");
    expect(reservedSystemRouteForNode(workspaceMedia)).toBeNull();
    expect(findWorkspaceNodeForRoute(tree, parseWorkspaceRoute("/media")!)).toBe(workspaceMedia);
  });

  it("parses direct read-only Trash item routes", () => {
    expect(parseWorkspaceRoute("/trash/1720000000000-acde-1234")).toEqual({
      view: "trash-item",
      id: "1720000000000-acde-1234"
    });
  });

  it("normalizes incoming case and escaped spaces and rejects invalid paths", () => {
    expect(parseWorkspaceRoute("/")).toEqual({ view: "home" });
    expect(workspaceUrlForNode(tree, tree)).toBe("/");
    expect(parseWorkspaceRoute("/MY%20PAGE")).toEqual({
      view: "node",
      slugPath: "my-page"
    });
    expect(parseWorkspaceRoute("/TRASH")).toEqual({ view: "trash" });
    expect(parseWorkspaceRoute("/SETTINGS")).toEqual({ view: "settings" });
    expect(parseWorkspaceRoute("/UPLOADS")).toEqual({ view: "uploads" });
    expect(parseWorkspaceRoute("/%2E%2E")).toBeNull();
  });

  it("avoids stealing a natural numeric slug while resolving case collisions", () => {
    const collisionTree: WorkspaceNode = {
      path: "",
      name: "Workspace",
      kind: "workspace",
      children: [
        { path: "My Page.md", name: "My Page.md", kind: "page" },
        { path: "My-Page.md", name: "My-Page.md", kind: "page" },
        { path: "My Page 2.md", name: "My Page 2.md", kind: "page" },
        { path: "Report.md", name: "Report.md", kind: "page" },
        { path: "report.md", name: "report.md", kind: "page" }
      ]
    };

    expect(workspaceUrlForNode(collisionTree.children![0]!, collisionTree)).toBe("/my-page");
    expect(workspaceUrlForNode(collisionTree.children![2]!, collisionTree)).toBe("/my-page-2");
    expect(workspaceUrlForNode(collisionTree.children![1]!, collisionTree)).toBe("/my-page-3");
    expect(workspaceUrlForNode(collisionTree.children![3]!, collisionTree)).toBe("/report");
    expect(workspaceUrlForNode(collisionTree.children![4]!, collisionTree)).toBe("/report-2");
  });
});

describe("workspace route keys", () => {
  const base = "http://127.0.0.1:3000";

  it("ignores the fragment so heading entries match the page on screen", () => {
    expect(workspaceRouteKey(`${base}/Notes/Plan#goals`, base)).toBe("/Notes/Plan");
    expect(workspaceRouteKey("/Notes/Plan", base)).toBe(workspaceRouteKey(`${base}/Notes/Plan#`, base));
    expect(workspaceRouteKey("/trash/abc?path=Old.md", base)).toBe("/trash/abc?path=Old.md");
  });

  it("compares app-built URLs with the browser's encoded location", () => {
    expect(workspaceRouteKey("/Заметки/План", base)).toBe(workspaceRouteKey(`${base}/%D0%97%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8/%D0%9F%D0%BB%D0%B0%D0%BD#x`, base));
    expect(workspaceRouteKey("/Notes/Plan", base)).not.toBe(workspaceRouteKey("/Notes/Plan?view=2", base));
  });
});
