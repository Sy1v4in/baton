import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";

/** The SPA's client-side routes (`/`, `/cards/...`, `/runs/...`): each is answered with its index. */
const SPA_ROUTE = /^\/(?:$|cards\/|runs\/)/;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Serves the built SPA in `staticDir`: its index for client-side routes, else the asset at `pathname`. */
export async function serveSpa(staticDir: string | undefined, pathname: string, response: ServerResponse): Promise<void> {
  if (SPA_ROUTE.test(pathname)) {
    const index = staticDir === undefined ? null : await fileSize(join(staticDir, "index.html"));
    if (index === null) {
      response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
      response.end("The dashboard SPA is not built: run `npm run dashboard` from the repository root.\n");
      return;
    }
    // The index names the hashed assets of the current build: never cache it.
    sendFile(response, join(staticDir as string, "index.html"), index, "no-cache");
    return;
  }
  const file = staticDir === undefined ? null : assetPath(staticDir, pathname);
  const size = file === null ? null : await fileSize(file);
  if (file === null || size === null) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found\n");
    return;
  }
  // Vite content-hashes what it emits under /assets/; anything else may change under the same name.
  sendFile(response, file, size, pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
}

/** The file `pathname` names inside `root`, or null when it is malformed or points outside. */
function assetPath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const base = resolve(root);
  const file = resolve(base, `.${decoded}`);
  return file.startsWith(base + sep) ? file : null;
}

async function fileSize(file: string): Promise<number | null> {
  try {
    const stats = await stat(file);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

function sendFile(response: ServerResponse, file: string, size: number, cacheControl: string): void {
  response.writeHead(200, {
    "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    "content-length": size,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  });
  createReadStream(file).pipe(response);
}
