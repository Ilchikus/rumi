import type {
  DatabaseFilterItem,
  DatabasePropertyDefinition,
  DatabaseRecord,
  DatabaseSort,
  WorkspaceNode
} from "@rumi/contracts";
import { databasePropertyDefinition, isFileTimeProperty } from "@rumi/contracts";
import { formatFileTime, recordPropertyValue } from "../../lib/fileTimes";
import { databaseFilterRuleComplete } from "../database/DatabaseFilterMenu";

/** How this browser lists one database in the sidebar. The database itself never changes. */
export interface SidebarDatabaseDisplay {
  /** Properties shown as labels next to an item's title. */
  properties: string[];
  sorts: DatabaseSort[];
  filters: DatabaseFilterItem[];
  filterMode: "and" | "or";
}

export type SidebarDatabaseDisplays = Readonly<Record<string, SidebarDatabaseDisplay>>;

interface DisplayStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

type Properties = Readonly<Record<string, DatabasePropertyDefinition>>;

/** Items listed at first, and added by each "Show more". */
export const SIDEBAR_DATABASE_BATCH_SIZE = 50;

export const EMPTY_SIDEBAR_DATABASE_DISPLAY: SidebarDatabaseDisplay = {
  properties: [],
  sorts: [],
  filters: [],
  filterMode: "and"
};

export function sidebarDatabaseDisplaysStorageKey(workspaceKey: string): string {
  return `rumi-new-sidebar-databases:v1:${encodeURIComponent(workspaceKey)}`;
}

export function readSidebarDatabaseDisplays(
  storage: DisplayStorage | null,
  workspaceKey: string
): SidebarDatabaseDisplays {
  if (!storage || !workspaceKey) return {};
  try {
    const value: unknown = JSON.parse(storage.getItem(sidebarDatabaseDisplaysStorageKey(workspaceKey)) ?? "{}");
    if (!isObject(value)) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([path, stored]) => {
      const display = storedDisplay(stored);
      return display && !isEmptySidebarDatabaseDisplay(display) ? [[path, display] as const] : [];
    }));
  } catch {
    return {};
  }
}

export function writeSidebarDatabaseDisplays(
  storage: DisplayStorage | null,
  workspaceKey: string,
  displays: SidebarDatabaseDisplays
): void {
  if (!storage || !workspaceKey) return;
  try {
    storage.setItem(sidebarDatabaseDisplaysStorageKey(workspaceKey), JSON.stringify(displays));
  } catch {
    // Browser preferences must never block workspace navigation.
  }
}

export function withSidebarDatabaseDisplay(
  displays: SidebarDatabaseDisplays,
  databasePath: string,
  display: SidebarDatabaseDisplay
): SidebarDatabaseDisplays {
  const { [databasePath]: _previous, ...others } = displays;
  return isEmptySidebarDatabaseDisplay(display) ? others : { ...others, [databasePath]: display };
}

/** Follows a renamed or moved database, also inside a renamed or moved folder. */
export function replaceSidebarDatabasePath(
  displays: SidebarDatabaseDisplays,
  previousPath: string,
  nextPath: string
): SidebarDatabaseDisplays {
  if (!previousPath || !nextPath || previousPath === nextPath) return displays;
  return Object.fromEntries(Object.entries(displays).map(([path, display]) => [
    path === previousPath || path.startsWith(`${previousPath}/`)
      ? `${nextPath}${path.slice(previousPath.length)}`
      : path,
    display
  ]));
}

export function isEmptySidebarDatabaseDisplay(display: SidebarDatabaseDisplay): boolean {
  return display.properties.length === 0 && display.sorts.length === 0 && display.filters.length === 0;
}

/** Drops what a changed database schema no longer has. Returns the same object when all of it still fits. */
export function fittingSidebarDatabaseDisplay(
  display: SidebarDatabaseDisplay,
  properties: Properties
): SidebarDatabaseDisplay {
  const exists = (property: string) => databasePropertyDefinition(property, properties) !== undefined;
  const fitFilters = (filters: readonly DatabaseFilterItem[]): DatabaseFilterItem[] =>
    filters.flatMap((filter): DatabaseFilterItem[] => {
      if (!("filters" in filter)) return databaseFilterRuleComplete(filter, properties) ? [filter] : [];
      const nested = fitFilters(filter.filters);
      return nested.length > 0 ? [{ ...filter, filters: nested }] : [];
    });
  const fitted = {
    ...display,
    properties: display.properties.filter((property) => property !== "title" && exists(property)),
    sorts: display.sorts.filter((sort) => exists(sort.property)),
    filters: fitFilters(display.filters)
  };
  return JSON.stringify(fitted) === JSON.stringify(display) ? display : fitted;
}

export interface SidebarDatabaseChildren {
  nodes: WorkspaceNode[];
  /** Items left out by the limit, not by a filter. */
  hiddenCount: number;
}

/**
 * The children to list below a database. Folders and nested databases always
 * stay; the limit, filters, and sorts apply to its items. The open item is
 * listed even when a filter or the limit would leave it out.
 */
export function sidebarDatabaseChildren(
  children: readonly WorkspaceNode[],
  display: SidebarDatabaseDisplay | undefined,
  records: readonly DatabaseRecord[] | undefined,
  limit: number,
  selectedPath: string | null
): SidebarDatabaseChildren {
  const items = children.filter((child) => child.kind === "page");
  const ordered = display && records ? orderedItems(items, display, records) : items;
  const visible = ordered.slice(0, limit);
  const selected = selectedPath === null ? undefined : items.find((item) => item.path === selectedPath);
  if (selected && !visible.includes(selected)) visible.push(selected);
  const hiddenCount = ordered.filter((item) => !visible.includes(item)).length;

  if (visible.length === children.length && !display?.sorts.length) {
    return { nodes: [...children], hiddenCount };
  }
  if (display?.sorts.length) {
    return { nodes: [...children.filter((child) => child.kind !== "page"), ...visible], hiddenCount };
  }
  // Without a sort, everything keeps its place in the tree.
  const shown = new Set(visible);
  return { nodes: children.filter((child) => child.kind !== "page" || shown.has(child)), hiddenCount };
}

function orderedItems(
  items: readonly WorkspaceNode[],
  display: SidebarDatabaseDisplay,
  records: readonly DatabaseRecord[]
): WorkspaceNode[] {
  const order = new Map(records.map((record, index) => [record.path, index]));
  // An item created since the last query is not known yet. It is listed last
  // until the query is repeated, unless a filter has to decide first.
  const known = items.filter((item) => display.filters.length === 0 || order.has(item.path));
  if (display.sorts.length === 0) return known;
  const rank = (item: WorkspaceNode) => order.get(item.path) ?? Number.MAX_SAFE_INTEGER;
  return known.sort((left, right) => rank(left) - rank(right));
}

export interface SidebarPropertyLabel {
  property: string;
  type: DatabasePropertyDefinition["type"];
  /** One entry for each option of a multi-select. */
  values: string[];
  checked?: boolean;
  /** A fuller text than the label has room for. */
  detail?: string;
}

/** The labels of one item. Properties without a value have none. */
export function sidebarPropertyLabels(
  record: DatabaseRecord,
  display: SidebarDatabaseDisplay,
  properties: Properties
): SidebarPropertyLabel[] {
  return display.properties.flatMap((property): SidebarPropertyLabel[] => {
    const type = databasePropertyDefinition(property, properties)?.type;
    if (!type) return [];
    const value = recordPropertyValue(record, property);
    if (isFileTimeProperty(property)) {
      const time = String(value);
      return [{ property, type, values: [formatFileTime(time, "day")], detail: formatFileTime(time) }];
    }
    if (type === "checkbox") return [{ property, type, values: [], checked: value === true }];
    const values = (Array.isArray(value) ? value : [value])
      .filter((entry) => typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean")
      .map((entry) => String(entry).trim())
      .filter(Boolean);
    return values.length > 0 ? [{ property, type, values }] : [];
  });
}

function storedDisplay(value: unknown): SidebarDatabaseDisplay | null {
  if (!isObject(value)) return null;
  const list = (key: string): unknown[] => Array.isArray(value[key]) ? value[key] as unknown[] : [];
  return {
    properties: list("properties").filter((property): property is string => typeof property === "string"),
    sorts: list("sorts").filter((sort): sort is DatabaseSort => isObject(sort) &&
      typeof sort.property === "string" && (sort.direction === "asc" || sort.direction === "desc")),
    filters: list("filters").filter(isStoredFilter),
    filterMode: value.filterMode === "or" ? "or" : "and"
  };
}

function isStoredFilter(value: unknown): value is DatabaseFilterItem {
  if (!isObject(value)) return false;
  return Array.isArray(value.filters)
    ? value.filters.every(isStoredFilter)
    : typeof value.property === "string" && typeof value.operator === "string";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
