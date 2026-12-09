/**
 * The run's page on the dashboard, from its base URL: the path run links on cards point to and the SPA routes.
 * It stays the same when the dashboard moves (spec, Further Notes). Each segment of the id is encoded on its own.
 *
 * Kept free of zod, so the SPA, which imports it from the `schemas` entry, bundles none of the schemas.
 */
export function runPath(id: string): string {
  return `/runs/${id.split("/").map(encodeURIComponent).join("/")}`;
}
