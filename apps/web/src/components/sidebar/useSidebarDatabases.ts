import { useEffect, useRef, useState } from "react";
import type { RumiApiClient } from "@rumi/api-client";
import type { QueryDatabaseResult, WorkspaceNode } from "@rumi/contracts";
import { databaseRefreshRevisionFor, type DatabaseRefreshRevisions } from "../database/databaseRefresh";
import {
  fittingSidebarDatabaseDisplay,
  type SidebarDatabaseDisplay,
  type SidebarDatabaseDisplays
} from "./sidebarDatabaseDisplay";

export type SidebarDatabaseApi = Pick<RumiApiClient, "queryDatabase">;

/** Queries the databases that have sidebar display settings, and keeps them current. */
export function useSidebarDatabases({
  api,
  tree,
  displays,
  refreshRevisions,
  onDisplayChange
}: {
  api: SidebarDatabaseApi | undefined;
  tree: WorkspaceNode | null;
  displays: SidebarDatabaseDisplays;
  refreshRevisions: DatabaseRefreshRevisions;
  /** Stores settings without what the database no longer has. */
  onDisplayChange: (databasePath: string, display: SidebarDatabaseDisplay) => void;
}): Readonly<Record<string, QueryDatabaseResult>> {
  const [results, setResults] = useState<Record<string, QueryDatabaseResult>>({});
  // One finished or running request for each database, identified by all it depends on.
  const requestsRef = useRef(new Map<string, { tree: WorkspaceNode; display: SidebarDatabaseDisplay; revision: number }>());
  const onDisplayChangeRef = useRef(onDisplayChange);
  onDisplayChangeRef.current = onDisplayChange;

  useEffect(() => {
    if (!api || !tree) return;
    const requests = requestsRef.current;
    const databasePaths = databasePathsIn(tree);

    for (const databasePath of requests.keys()) {
      if (displays[databasePath] && databasePaths.has(databasePath)) continue;
      requests.delete(databasePath);
      setResults(({ [databasePath]: _removed, ...others }) => others);
    }

    for (const [databasePath, display] of Object.entries(displays)) {
      if (!databasePaths.has(databasePath)) continue;
      const revision = databaseRefreshRevisionFor(refreshRevisions, databasePath);
      const previous = requests.get(databasePath);
      if (previous?.tree === tree && previous.display === display && previous.revision === revision) continue;

      const request = { tree, display, revision };
      requests.set(databasePath, request);
      void querySidebarDatabase(api, databasePath, display).then(({ result, fitted }) => {
        if (requests.get(databasePath) !== request) return;
        setResults((current) => ({ ...current, [databasePath]: result }));
        if (fitted !== display) onDisplayChangeRef.current(databasePath, fitted);
      }).catch(() => {
        // The last known list stays. The next change of the database tries again.
        if (requests.get(databasePath) === request) requests.delete(databasePath);
      });
    }
  }, [api, displays, refreshRevisions, tree]);

  return results;
}

async function querySidebarDatabase(
  api: SidebarDatabaseApi,
  databasePath: string,
  display: SidebarDatabaseDisplay
): Promise<{ result: QueryDatabaseResult; fitted: SidebarDatabaseDisplay }> {
  const query = ({ filters, filterMode, sorts }: SidebarDatabaseDisplay) =>
    api.queryDatabase({ databasePath, filters, filterMode, sorts });
  try {
    const result = await query(display);
    const fitted = fittingSidebarDatabaseDisplay(display, result.schema.properties);
    return { result: fitted === display ? result : await query(fitted), fitted };
  } catch {
    // A sort or filter the database rejects: a property was renamed or removed.
    const base = await api.queryDatabase({ databasePath });
    const fitted = fittingSidebarDatabaseDisplay(display, base.schema.properties);
    return { result: await query(fitted), fitted };
  }
}

function databasePathsIn(tree: WorkspaceNode): Set<string> {
  const paths = new Set<string>();
  const visit = (node: WorkspaceNode) => {
    if (node.kind === "database") paths.add(node.path);
    node.children?.forEach(visit);
  };
  visit(tree);
  return paths;
}
