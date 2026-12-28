import {
  FILE_TIME_PROPERTIES,
  fileTimeValue,
  isFileTimeProperty,
  type DatabasePropertyDefinition,
  type DatabaseRecord,
  type FileTimeProperty
} from "@rumi/contracts";

const FILE_TIME_LABELS: Record<FileTimeProperty, string> = {
  "file.created": "Created time",
  "file.changed": "Changed time"
};

/** The name of a property as people see it. */
export function propertyLabel(property: string): string {
  if (property === "title") return "Name";
  return isFileTimeProperty(property) ? FILE_TIME_LABELS[property] : property;
}

/** A database's own properties, then the file times every item has. */
export function databasePropertyNames(
  properties: Readonly<Record<string, DatabasePropertyDefinition>> | undefined
): string[] {
  return [...Object.keys(properties ?? {}), ...FILE_TIME_PROPERTIES];
}

export function recordPropertyValue(record: DatabaseRecord, property: string): unknown {
  return isFileTimeProperty(property) ? fileTimeValue(record, property) : record.frontmatter[property];
}

/** A file time in the reader's language and time zone. */
export function formatFileTime(value: string | undefined, detail: "day" | "minute" = "minute"): string {
  const date = new Date(value ?? "");
  if (Number.isNaN(date.valueOf())) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    ...(detail === "minute" ? { timeStyle: "short" as const } : {})
  }).format(date);
}

interface FileTimeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** The file times this browser shows among the properties of every page. */
export function readPageFileTimes(storage: FileTimeStorage | null, workspaceKey: string): FileTimeProperty[] {
  if (!storage || !workspaceKey) return [];
  try {
    const stored: unknown = JSON.parse(storage.getItem(pageFileTimesStorageKey(workspaceKey)) ?? "[]");
    return Array.isArray(stored) ? FILE_TIME_PROPERTIES.filter((property) => stored.includes(property)) : [];
  } catch {
    return [];
  }
}

export function writePageFileTimes(
  storage: FileTimeStorage | null,
  workspaceKey: string,
  shown: readonly FileTimeProperty[]
): void {
  if (!storage || !workspaceKey) return;
  try {
    storage.setItem(pageFileTimesStorageKey(workspaceKey), JSON.stringify(shown));
  } catch {
    // Browser preferences must never block page editing.
  }
}

export function pageFileTimesStorageKey(workspaceKey: string): string {
  return `rumi-new-page-file-times:v1:${encodeURIComponent(workspaceKey)}`;
}
