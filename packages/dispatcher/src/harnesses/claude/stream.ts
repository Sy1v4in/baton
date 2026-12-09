import { z } from "zod";
import type { ToolCall } from "../harness.ts";

/**
 * Claude Code's built-in file tools and the input field the timeline shows for each. The tools Sandcastle
 * types itself (`Bash`, `WebSearch`, `WebFetch`, `Agent`) are left out, so they are not recorded twice.
 */
const FILE_TOOLS = new Map([
  ["Read", "file_path"],
  ["Edit", "file_path"],
  ["Write", "file_path"],
  ["Grep", "pattern"],
  ["Glob", "pattern"],
]);

const assistantMessageSchema = z.object({ type: z.literal("assistant"), message: z.object({ content: z.array(z.unknown()) }) });
const toolUseSchema = z.object({ type: z.literal("tool_use"), name: z.string(), input: z.record(z.string(), z.unknown()) });

/** The file tool calls in one line of Claude Code's `stream-json` output: the `tool_use` blocks of an assistant message. */
export function parseClaudeLine(line: string): ToolCall[] {
  const message = assistantMessageSchema.safeParse(parseJson(line));
  if (!message.success) return [];
  return message.data.message.content.flatMap((block) => {
    const toolUse = toolUseSchema.safeParse(block);
    if (!toolUse.success) return [];
    const { name, input } = toolUse.data;
    const field = FILE_TOOLS.get(name);
    const text = field === undefined ? undefined : input[field];
    return typeof text === "string" ? [{ tool: name, text }] : [];
  });
}

/** A line that is not JSON (a log line, a truncated write) holds no tool call. */
function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
