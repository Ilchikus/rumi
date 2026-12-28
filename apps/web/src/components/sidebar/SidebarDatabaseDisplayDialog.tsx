import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ArrowDown } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowUp } from "@phosphor-icons/react/dist/csr/ArrowUp";
import { Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { Trash } from "@phosphor-icons/react/dist/csr/Trash";
import type { DatabasePropertyDefinition, WorkspaceNode } from "@rumi/contracts";
import { DatabaseFilterMenu, databaseFilterRuleCount } from "../database/DatabaseFilterMenu";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "../ui/dialog";
import {
  EMPTY_SIDEBAR_DATABASE_DISPLAY,
  isEmptySidebarDatabaseDisplay,
  type SidebarDatabaseDisplay
} from "./sidebarDatabaseDisplay";
import type { SidebarDatabaseApi } from "./useSidebarDatabases";

const SELECT_CLASS =
  "h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring";
const ICON_BUTTON_CLASS =
  "grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";

/** Labels, sorts, and filters of one database in this browser's sidebar. Changes apply at once. */
export function SidebarDatabaseDisplayDialog({
  api,
  node,
  title,
  display = EMPTY_SIDEBAR_DATABASE_DISPLAY,
  onChange,
  onClose
}: {
  api: SidebarDatabaseApi;
  node: WorkspaceNode | null;
  title: string;
  display: SidebarDatabaseDisplay | undefined;
  onChange: (display: SidebarDatabaseDisplay) => void;
  onClose: () => void;
}): ReactElement {
  const databasePath = node?.path ?? null;
  const [properties, setProperties] = useState<Record<string, DatabasePropertyDefinition> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setProperties(null);
    setFailed(false);
    if (databasePath === null) return;
    let current = true;
    api.queryDatabase({ databasePath }).then(
      (result) => { if (current) setProperties(result.schema.properties); },
      () => { if (current) setFailed(true); }
    );
    return () => { current = false; };
  }, [api, databasePath]);

  const names = Object.keys(properties ?? {});
  const filterCount = databaseFilterRuleCount(display.filters);
  const unsorted = ["title", ...names].filter((name) => !display.sorts.some((sort) => sort.property === name));
  const updateSort = (index: number, change: Partial<SidebarDatabaseDisplay["sorts"][number]>) => onChange({
    ...display,
    sorts: display.sorts.map((sort, candidate) => candidate === index ? { ...sort, ...change } : sort)
  });

  return (
    <Dialog open={node !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent data-sidebar-database-display="">
        <DialogHeader>
          <DialogTitle>{title} in the sidebar</DialogTitle>
          <DialogDescription>
            Saved in this browser only. The database and its views do not change.
          </DialogDescription>
        </DialogHeader>

        {properties === null ? (
          <p className="py-6 text-sm text-muted-foreground" role="status">
            {failed ? "The database could not be loaded." : "Loading properties…"}
          </p>
        ) : (
          <div className="grid max-h-[60vh] gap-5 overflow-y-auto">
            <fieldset>
              <legend className="mb-1 text-xs font-semibold">Labels next to the title</legend>
              {names.length === 0 && (
                <p className="text-sm text-muted-foreground">This database has no properties yet.</p>
              )}
              {names.map((name) => (
                <label key={name} className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-1 text-sm hover:bg-accent">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-primary"
                    checked={display.properties.includes(name)}
                    onChange={(event) => onChange({
                      ...display,
                      // Labels follow the order of the database's properties.
                      properties: names.filter((candidate) => candidate === name
                        ? event.target.checked
                        : display.properties.includes(candidate))
                    })}
                  />
                  <span className="min-w-0 truncate">{name}</span>
                </label>
              ))}
            </fieldset>

            <section aria-label="Sort">
              <h3 className="mb-1 text-xs font-semibold">Sort</h3>
              <div className="grid gap-1.5">
                {display.sorts.map((sort, index) => (
                  <div key={sort.property} className="flex items-center gap-1.5">
                    <select
                      className={SELECT_CLASS}
                      aria-label="Sort property"
                      value={sort.property}
                      onChange={(event) => updateSort(index, { property: event.target.value })}
                    >
                      {["title", ...names]
                        .filter((name) => name === sort.property || unsorted.includes(name))
                        .map((name) => <option key={name} value={name}>{name === "title" ? "Name" : name}</option>)}
                    </select>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => updateSort(index, { direction: sort.direction === "asc" ? "desc" : "asc" })}
                    >
                      {sort.direction === "asc" ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
                      {sort.direction === "asc" ? "Ascending" : "Descending"}
                    </Button>
                    <button
                      type="button"
                      className={ICON_BUTTON_CLASS}
                      aria-label="Remove sort"
                      onClick={() => onChange({
                        ...display,
                        sorts: display.sorts.filter((_, candidate) => candidate !== index)
                      })}
                    >
                      <Trash size={14} />
                    </button>
                  </div>
                ))}
                {unsorted.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="justify-self-start"
                    onClick={() => onChange({
                      ...display,
                      sorts: [...display.sorts, { property: unsorted[0]!, direction: "asc" }]
                    })}
                  >
                    <Plus size={14} />
                    Add sort
                  </Button>
                )}
              </div>
            </section>

            <section aria-label="Filter">
              <h3 className="mb-1 text-xs font-semibold">Filter</h3>
              <div className="flex items-center gap-2">
                <DatabaseFilterMenu
                  properties={properties}
                  filters={display.filters}
                  filterMode={display.filterMode}
                  onChange={async (filters, filterMode) => {
                    onChange({ ...display, filters, filterMode });
                    return true;
                  }}
                />
                <span className="text-sm text-muted-foreground">
                  {filterCount === 0 ? "All items are listed" : `${filterCount} ${filterCount === 1 ? "rule" : "rules"}`}
                </span>
              </div>
            </section>
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isEmptySidebarDatabaseDisplay(display)}
            onClick={() => onChange(EMPTY_SIDEBAR_DATABASE_DISPLAY)}
          >
            Reset
          </Button>
          <Button type="button" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
