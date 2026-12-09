import type { Route } from "../http.ts";
import { boardRoutes } from "./boards.ts";
import { runEventRoutes } from "./run-events.ts";
import { runRoutes } from "./runs.ts";

/** Every API route. One module per route group; add a group by spreading its routes here. */
export const apiRoutes: Route[] = [...boardRoutes, ...runRoutes, ...runEventRoutes];
