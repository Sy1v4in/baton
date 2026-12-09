/**
 * Why a `fetch` call never got a response (`ECONNRESET`, `ENOTFOUND`, ...), or undefined when the error
 * is anything else. Node's fetch rejects with a TypeError "fetch failed" whose cause holds the socket error.
 */
export function networkFailure(error: unknown): string | undefined {
  if (!(error instanceof TypeError) || error.message !== "fetch failed") return undefined;
  const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
  if (typeof cause?.code === "string") return cause.code;
  return typeof cause?.message === "string" ? cause.message : "fetch failed";
}
