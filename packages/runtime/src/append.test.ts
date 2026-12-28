import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RumiEventEnvelope } from "@rumi/contracts";
import { createTempWorkspace, WorkspaceRuntime } from "./index";

const cleanupPaths: string[] = [];

afterEach(async () => {
  for (const cleanupPath of cleanupPaths.splice(0)) await fs.rm(cleanupPath, { recursive: true, force: true });
});

async function workspace(files: Record<string, string>) {
  const root = await createTempWorkspace();
  cleanupPaths.push(root);
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content, "utf8");
  }
  const runtime = await WorkspaceRuntime.open({ rootPath: root });
  return { runtime, read: (name: string) => fs.readFile(path.join(root, name), "utf8") };
}

describe("appendToPage", () => {
  it("adds Markdown to the end and leaves the rest of the file byte for byte", async () => {
    const original = "---\nstatus:   'done'  # kept\n---\n# Title\n\nBody\n\n\n";
    const { runtime, read } = await workspace({ "Target.md": original });
    const events: RumiEventEnvelope[] = [];
    runtime.events.subscribe((event) => events.push(event));

    const result = await runtime.appendToPage({ path: "Target.md", markdownBody: "\n- one\n- two\n\n" });

    expect(await read("Target.md")).toBe("---\nstatus:   'done'  # kept\n---\n# Title\n\nBody\n\n- one\n- two\n");
    expect(result).toMatchObject({ status: "ok", path: "Target.md" });
    expect((await runtime.openPage("Target.md")).version).toBe(result.version);
    expect(events).toEqual([expect.objectContaining({
      event: expect.objectContaining({ name: "page.changed", path: "Target.md", version: result.version })
    })]);
  });

  it("keeps the previous text in the page history", async () => {
    const { runtime } = await workspace({ "Target.md": "Before" });
    await runtime.appendToPage({ path: "Target.md", markdownBody: "After" });
    const baseline = (await runtime.listRevisions("Target.md")).at(-1);
    expect((await runtime.getRevision(baseline!.revisionId)).markdown).toBe("Before");
  });

  it("writes to empty pages, folders, databases, and Windows line endings", async () => {
    const { runtime, read } = await workspace({
      "Empty.md": "",
      "Properties.md": "---\nstatus: done\n---\n",
      "Windows.md": "One\r\n",
      "Projects/Projects.index.md": "Folder",
      "Tasks/Tasks.db.md": "---\ntype: database\nproperties: {}\n---\nTasks"
    });
    await runtime.appendToPage({ path: "Empty.md", markdownBody: "Text" });
    await runtime.appendToPage({ path: "Properties.md", markdownBody: "Text" });
    await runtime.appendToPage({ path: "Windows.md", markdownBody: "Two\nThree" });
    await runtime.appendToPage({ path: "Projects", markdownBody: "Text" });
    await runtime.appendToPage({ path: "Tasks", markdownBody: "Text" });

    expect(await read("Empty.md")).toBe("Text\n");
    expect(await read("Properties.md")).toBe("---\nstatus: done\n---\nText\n");
    expect(await read("Windows.md")).toBe("One\r\n\r\nTwo\r\nThree\r\n");
    expect(await read("Projects/Projects.index.md")).toBe("Folder\n\nText");
    expect(await read("Tasks/Tasks.db.md")).toMatch(/^---\ntype: database\nproperties: \{\}\n---\nTasks\n\nText$/u);
  });

  it("does not turn a leading divider into frontmatter", async () => {
    const { runtime } = await workspace({ "Empty.md": "", "Source.md": "", "Tasks/Tasks.db.md": "---\ntype: database\n---\n" });
    await runtime.appendToPage({ path: "Empty.md", markdownBody: "---\n\nstatus: x\n\n---" });
    expect((await runtime.openPage("Empty.md")).frontmatter).toEqual({});
    const record = await runtime.createDatabaseRecord({
      databasePath: "Tasks", name: "One", sourcePath: "Source.md", markdownBody: "---\n\nstatus: x\n\n---"
    });
    expect((await runtime.openPage(record.path)).frontmatter).toEqual({});
  });

  it("keeps relative links working in a page or database item of another folder", async () => {
    const { runtime, read } = await workspace({
      "Projects/Source.md": "",
      "Projects/Plan.md": "",
      "Target.md": "",
      "Tasks/Tasks.db.md": "---\ntype: database\n---\n"
    });
    const moved = { markdownBody: "[Plan](Plan.md)", sourcePath: "Projects/Source.md" };
    await runtime.appendToPage({ path: "Target.md", ...moved });
    expect(await read("Target.md")).toBe("[Plan](Projects/Plan.md)\n");
    const record = await runtime.createDatabaseRecord({ databasePath: "Tasks", name: "One", ...moved });
    expect(await read(record.path)).toBe("[Plan](../Projects/Plan.md)");
  });

  it("refuses empty content, the same page, and missing pages", async () => {
    const { runtime, read } = await workspace({ "Target.md": "Body" });
    await expect(runtime.appendToPage({ path: "Target.md", markdownBody: " \n" })).rejects.toThrow("nothing to add");
    await expect(runtime.appendToPage({ path: "Target.md", markdownBody: "x", sourcePath: "Target.md" }))
      .rejects.toThrow("already on this page");
    await expect(runtime.appendToPage({ path: "Missing.md", markdownBody: "x" })).rejects.toThrow();
    expect(await read("Target.md")).toBe("Body");
  });
});
