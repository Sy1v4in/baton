import { useEffect, useState } from "react";
import type { ApiError } from "../../../shared/api.ts";

/** A non-2xx answer from the API, with the server's own message. */
export class ApiRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** GETs `path` on the dashboard's API (`/api/...`) and returns its JSON body. Throws `ApiRequestError` on non-2xx. */
export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" }, signal });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new ApiRequestError(response.status, body?.error ?? `${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export type ApiState<T> =
  | { status: "loading" }
  | { status: "error"; error: ApiRequestError | Error }
  | { status: "ok"; data: T };

/** Loads `path` once per value of `path`; a later path cancels the earlier request. */
export function useApi<T>(path: string): ApiState<T> {
  const [state, setState] = useState<ApiState<T>>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    apiGet<T>(path, controller.signal).then(
      (data) => setState({ status: "ok", data }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "error", error: error as Error });
      },
    );
    return () => controller.abort();
  }, [path]);
  return state;
}
