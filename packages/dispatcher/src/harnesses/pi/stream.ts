import { z } from "zod";
import type { ToolCall } from "../harness.ts";

type FileTool = {
  /** The name the timeline shows, capitalised like the `Bash` Sandcastle types for pi's `bash`. */
  tool: string;
  /** The argument the timeline shows. */
  field: string;
  /** What pi uses when the argument is left out. */
  fallback?: string;
};

/**
 * pi's built-in file tools, by the name pi gives them. `bash`, the only one Sandcastle types, is left out, so it
 * is not recorded twice.
 */
const FILE_TOOLS = new Map<string, FileTool>([
  ["read", { tool: "Read", field: "path" }],
  ["edit", { tool: "Edit", field: "path" }],
  ["write", { tool: "Write", field: "path" }],
  ["grep", { tool: "Grep", field: "pattern" }],
  ["find", { tool: "Find", field: "pattern" }],
  ["ls", { tool: "Ls", field: "path", fallback: "." }],
]);

/** The event pi prints as it runs a tool; the model's streamed `toolcall_end` comes earlier and is not counted. */
const toolStartSchema = z.object({
  type: z.literal("tool_execution_start"),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()),
});

/** The file tool calls in one line of pi's `--mode json` output: a `tool_execution_start` event. */
export function parsePiLine(line: string): ToolCall[] {
  const event = toolStartSchema.safeParse(parseJson(line));
  if (!event.success) return [];
  const known = FILE_TOOLS.get(event.data.toolName);
  if (!known) return [];
  const text = event.data.args[known.field] ?? known.fallback;
  return typeof text === "string" ? [{ tool: known.tool, text }] : [];
}

/** A line that is not JSON (a log line, a truncated write) holds no tool call. */
function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
