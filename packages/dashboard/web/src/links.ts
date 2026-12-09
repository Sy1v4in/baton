import { runPath } from "@kanban-agents/dispatcher-records/schemas";

/** Hrefs of the SPA's pages. Ids and keys keep their `/` as path separators; each segment is encoded. */

export function encodeSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** The inverse of `encodeSegments`, for a path captured by the router (which does not decode). Malformed stays as is. */
export function decodeSegments(path: string): string {
  try {
    return path.split("/").map(decodeURIComponent).join("/");
  } catch {
    return path;
  }
}

export const homeHref = "/";

/** The run's page: the same path the run links on cards point to. */
export const runHref = runPath;

export function cardHref(repository: string, cardKey: string): string {
  return `/cards/${encodeSegments(repository)}/${encodeURIComponent(cardKey)}`;
}
