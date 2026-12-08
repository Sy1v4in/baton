import { claude } from "./claude/index.ts";
import type { HarnessModule, HarnessName } from "./harness.ts";
import { pi } from "./pi/index.ts";

/** Every wired harness, checked against the name union so adding one to either side is a type error. */
export const HARNESS_MODULES = { claude, pi } satisfies Record<HarnessName, HarnessModule>;
