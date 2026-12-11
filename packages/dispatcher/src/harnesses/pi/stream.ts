import { z } from "zod";
import type { ToolCall } from "../harness.ts";
import { parseJson } from "../staging.ts";

type Tool = {
  /** The name the timeline shows, capitalised like Claude Code's. */
  tool: string;
  /** The argument the timeline shows. */
  field: string;
  /** What pi uses when the argument is left out. */
  fallback?: string;
};

/** pi's built-in tools, by the name pi gives them. */
const TOOLS = new Map<string, Tool>([
  ["bash", { tool: "Bash", field: "command" }],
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

/** The tool calls in one line of pi's `--mode json` output: a `tool_execution_start` event. */
export function parsePiLine(line: string): ToolCall[] {
  const event = toolStartSchema.safeParse(parseJson(line));
  if (!event.success) return [];
  const known = TOOLS.get(event.data.toolName);
  if (!known) return [];
  const text = event.data.args[known.field] ?? known.fallback;
  return typeof text === "string" ? [{ tool: known.tool, text }] : [];
}
