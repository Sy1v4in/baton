/**
 * The API's wire types, shared by the server and the SPA. Type-only: the SPA bundles none of the server's code.
 * Records types come from the records' schemas entry, which, unlike the package's main entry, needs no Node types.
 */

/** The body of every error response (4xx, 5xx) from `/api`. */
export type ApiError = { error: string };
