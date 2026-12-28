import { describe, expect, it } from "vitest";
import {
  databasePropertyNames,
  formatFileTime,
  pageFileTimesStorageKey,
  propertyLabel,
  readPageFileTimes,
  recordPropertyValue,
  writePageFileTimes
} from "./fileTimes";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value)
  };
}

describe("file times", () => {
  it("follow a database's own properties under readable names", () => {
    expect(databasePropertyNames({ created: { type: "date" } }).map(propertyLabel))
      .toEqual(["created", "Created time", "Changed time"]);
    expect(propertyLabel("title")).toBe("Name");
  });

  it("are read from the item, not its frontmatter", () => {
    const record = {
      path: "Tasks/A.md", title: "A", version: "1",
      frontmatter: { "file.created": "wrong", created: "own" },
      createdAt: "2026-03-01T12:00:00.000Z", changedAt: "2026-04-02T12:00:00.000Z"
    };
    expect(recordPropertyValue(record, "file.created")).toBe(record.createdAt);
    expect(recordPropertyValue(record, "file.changed")).toBe(record.changedAt);
    expect(recordPropertyValue(record, "created")).toBe("own");
  });

  it("show nothing for a missing or damaged time", () => {
    expect(formatFileTime(undefined)).toBe("");
    expect(formatFileTime("yesterday")).toBe("");
  });

  it("are shown on pages per workspace, in a fixed order", () => {
    const storage = memoryStorage();
    writePageFileTimes(storage, "/one", ["file.changed", "file.created"]);
    expect(readPageFileTimes(storage, "/one")).toEqual(["file.created", "file.changed"]);
    expect(readPageFileTimes(storage, "/two")).toEqual([]);
    expect(readPageFileTimes(memoryStorage({ [pageFileTimesStorageKey("/one")]: "{broken" }), "/one")).toEqual([]);
    expect(readPageFileTimes(memoryStorage({ [pageFileTimesStorageKey("/one")]: '["title"]' }), "/one")).toEqual([]);
  });
});
