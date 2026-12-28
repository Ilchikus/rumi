import type { Stats } from "node:fs";
import type { FileTimes } from "@rumi/contracts";

/**
 * When a file was created and last changed. Copying, syncing, or restoring files
 * gives them a new creation date, so an earlier change or saved revision wins.
 */
export function fileTimes(
  stat: Pick<Stats, "birthtimeMs" | "mtimeMs">,
  firstRevisionAt?: string
): FileTimes {
  const known = [
    stat.mtimeMs,
    // Some file systems report no creation date.
    ...(stat.birthtimeMs > 0 ? [stat.birthtimeMs] : []),
    ...(firstRevisionAt ? [Date.parse(firstRevisionAt)] : [])
  ].filter(Number.isFinite);
  return {
    createdAt: new Date(Math.min(...known)).toISOString(),
    changedAt: new Date(stat.mtimeMs).toISOString()
  };
}
