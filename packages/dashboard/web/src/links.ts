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

export function runHref(id: string): string {
  return `/runs/${encodeSegments(id)}`;
}

export function cardHref(repository: string, cardKey: string): string {
  return `/cards/${encodeSegments(repository)}/${encodeURIComponent(cardKey)}`;
}
