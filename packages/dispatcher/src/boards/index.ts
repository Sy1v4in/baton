import { github } from "./github.ts";
import { linear } from "./linear.ts";
import type { BoardModule, BoardName } from "./module.ts";

/** Every wired board, checked against the name union so adding one to either side is a type error. */
export const BOARD_MODULES = { linear, github } satisfies Record<BoardName, BoardModule>;
