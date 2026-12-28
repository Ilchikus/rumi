import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileTimes } from "./file-times";
import { WorkspaceRuntime } from "./index";

let root: string;
let runtime: WorkspaceRuntime;

const at = (value: string) => new Date(value);
const file = (relPath: string) => path.join(root, relPath);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rumi-file-times-"));
  await fs.mkdir(file("Tasks"));
  await fs.writeFile(file("Tasks/Tasks.db.md"), "---\ntype: database\nproperties:\n  created:\n    type: date\n---\n");
  for (const [name, changed] of [["A", "2026-03-02T23:30:00Z"], ["B", "2026-01-05T10:00:00Z"], ["C", "2026-05-06T10:00:00Z"]]) {
    await fs.writeFile(file(`Tasks/${name}.md`), `---\ncreated: "2020-01-0${"ABC".indexOf(name!) + 1}"\n---\n${name}\n`);
    await fs.utimes(file(`Tasks/${name}.md`), at(changed!), at(changed!));
  }
  runtime = await WorkspaceRuntime.open({ rootPath: root });
});

afterEach(async () => {
  await runtime.flushBackgroundTasks();
  await fs.rm(root, { recursive: true, force: true });
});

const names = async (request: Omit<Parameters<WorkspaceRuntime["queryDatabase"]>[0], "databasePath">) =>
  (await runtime.queryDatabase({ databasePath: "Tasks", ...request })).records.map((record) => record.title).join("");

describe("fileTimes", () => {
  const stat = { birthtimeMs: Date.parse("2026-02-01"), mtimeMs: Date.parse("2026-03-01") };

  it("uses the earliest date the file is known to exist as its creation", () => {
    expect(fileTimes(stat).createdAt).toBe("2026-02-01T00:00:00.000Z");
    expect(fileTimes(stat, "2026-01-01T00:00:00.000Z").createdAt).toBe("2026-01-01T00:00:00.000Z");
    // A copied file is newer than its last change.
    expect(fileTimes({ ...stat, mtimeMs: Date.parse("2025-06-01") }).createdAt).toBe("2025-06-01T00:00:00.000Z");
  });

  it("falls back to the last change without a creation date", () => {
    expect(fileTimes({ ...stat, birthtimeMs: 0 }).createdAt).toBe("2026-03-01T00:00:00.000Z");
  });
});

describe("file times of pages and database items", () => {
  it("sorts by them, apart from a property of a similar name", async () => {
    expect(await names({ sorts: [{ property: "file.changed", direction: "asc" }] })).toBe("BAC");
    expect(await names({ sorts: [{ property: "file.created", direction: "desc" }] })).toBe("CAB");
    expect(await names({ sorts: [{ property: "created", direction: "asc" }] })).toBe("ABC");
  });

  it("filters by the day in the reader's time zone", async () => {
    const on = (value: string, timeZone: string) =>
      names({ filters: [{ property: "file.changed", operator: "equals", value }], timeZone });
    expect(await on("2026-03-02", "UTC")).toBe("A");
    expect(await on("2026-03-02", "Europe/Warsaw")).toBe("");
    expect(await on("2026-03-03", "Europe/Warsaw")).toBe("A");
    expect(await names({
      filters: [{ property: "file.changed", operator: "greater-than", value: "2026-01-05" }],
      timeZone: "UTC"
    })).toBe("AC");
    await expect(names({ timeZone: "Nowhere/City" })).rejects.toThrow("Unknown time zone");
  });

  it("saves them in a view without changing the items", async () => {
    const before = await runtime.queryDatabase({ databasePath: "Tasks" });
    const view = before.schema.views[0]!;
    const saved = await runtime.updateDatabaseView({
      databasePath: "Tasks",
      viewId: view.id,
      name: view.name,
      baseVersion: before.schemaVersion,
      columns: ["created", "file.changed"],
      sorts: [{ property: "file.changed", direction: "desc" }],
      filters: [{ property: "file.created", operator: "less-than", value: "2026-05-01" }]
    });
    expect(saved.status).toBe("saved");
    const after = await runtime.queryDatabase({ databasePath: "Tasks", viewId: view.id, timeZone: "UTC" });
    expect(after.schema.views[0]!.columns).toEqual(["created", "file.changed"]);
    expect(after.records.map((record) => record.title)).toEqual(["A", "B"]);
    expect(after.records.map((record) => record.version)).toEqual(before.records.slice(0, 2).map((record) => record.version));
  });

  it("keeps the creation time and updates the change time on save, rename, and replacement", async () => {
    const page = await runtime.openPage("Tasks/A.md");
    expect(page.changedAt).toBe("2026-03-02T23:30:00.000Z");
    const saved = await runtime.savePage({
      path: page.path, baseVersion: page.version, frontmatter: {}, markdownBody: "Changed", reason: "manual-save"
    });
    if (saved.status !== "saved") throw new Error("not saved");
    expect(Date.parse(saved.changedAt)).toBeGreaterThan(Date.parse(page.changedAt!));

    await new Promise((resolve) => setTimeout(resolve, 30));
    const renamed = await runtime.renameNode({ path: "Tasks/A.md", newName: "Z" });
    // Replacing the file, as a sync or a server move does, gives it new dates.
    // Its first saved revision still tells when it was there already.
    const replacedAt = Date.now();
    await fs.copyFile(file("Tasks/Z.md"), file("Tasks/copy"));
    await fs.rename(file("Tasks/copy"), file("Tasks/Z.md"));
    const replaced = await runtime.openPage(renamed.path);
    expect(Date.parse(replaced.createdAt!)).toBeLessThan(replacedAt);
    expect(replaced.changedAt! > saved.changedAt).toBe(true);
  });

  it("rejects editing them and creating a property of that name", async () => {
    await expect(runtime.updateDatabaseRecordProperty({
      databasePath: "Tasks", recordPath: "Tasks/A.md", property: "file.created", value: "2026-01-01"
    })).rejects.toThrow("cannot be edited");
    const { schemaVersion } = await runtime.queryDatabase({ databasePath: "Tasks" });
    await expect(runtime.createDatabaseProperty({
      databasePath: "Tasks", property: "File.Created", type: "date", baseVersion: schemaVersion
    })).rejects.toThrow("reserved for the file's own times");
  });
});
