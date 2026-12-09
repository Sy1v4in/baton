import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RUN_FILE, runDirOf, SANDCASTLE_LOG_FILE, TRANSCRIPT_DIR } from "./layout.ts";

/**
 * Test-only access to the records layout, the single exception to "tests read the records through the reader"
 * (spec, Testing Decisions). It covers what no public entry point can show or produce:
 *
 * - the reader serves neither the Sandcastle log nor Claude Code's subagent sessions, nor the transcript of a run
 *   the startup sweep closed, yet their redaction is a guarantee of the records;
 * - only a damaged disk or another tool writes a corrupt run file.
 */

/** A file of the run's directory the reader does not serve: its Sandcastle log, or a file of its transcript. */
export type UnservedRunFile = typeof SANDCASTLE_LOG_FILE | `${typeof TRANSCRIPT_DIR}/${string}`;

export async function readRunFile(recordsDir: string, runId: string, file: UnservedRunFile): Promise<string> {
  return readFile(join(runDirOf(recordsDir, runId) ?? fail(runId), file), "utf8");
}

/** Overwrites the run's metadata with something that does not parse. */
export async function corruptRunRecord(recordsDir: string, runId: string): Promise<void> {
  await writeFile(join(runDirOf(recordsDir, runId) ?? fail(runId), RUN_FILE), "{ not json");
}

function fail(runId: string): never {
  throw new Error(`malformed run id ${runId}`);
}
