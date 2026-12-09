import { type IncomingMessage, request } from "node:http";

/** One Server-Sent Events message, as an `EventSource` would dispatch it. */
export type SseMessage = { event: string; id?: string; data: string };

export type SseStream = {
  status: number;
  /** The next message; rejects when the stream ends before one arrives. */
  next(): Promise<SseMessage>;
  /** Every message until the server ends the stream. */
  rest(): Promise<SseMessage[]>;
  /** Hangs up, as a browser tab being closed. */
  close(): void;
};

/** Subscribes to an SSE endpoint with node:http (as a browser would, Host included), optionally resuming. */
export function subscribe(url: string, options: { lastEventId?: string } = {}): Promise<SseStream> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { accept: "text/event-stream" };
    if (options.lastEventId !== undefined) headers["last-event-id"] = options.lastEventId;
    const req = request(url, { headers }, (res) => resolve(stream(res, () => req.destroy())));
    req.on("error", reject);
    req.end();
  });
}

function stream(res: IncomingMessage, hangUp: () => void): SseStream {
  const queue: SseMessage[] = [];
  const waiting: { resolve(message: SseMessage): void; reject(error: Error): void }[] = [];
  let ended = false;
  let buffer = "";
  res.setEncoding("utf8");
  res.on("data", (chunk: string) => {
    buffer += chunk;
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const message = parse(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      if (message) {
        const waiter = waiting.shift();
        if (waiter) waiter.resolve(message);
        else queue.push(message);
      }
      boundary = buffer.indexOf("\n\n");
    }
  });
  const end = () => {
    ended = true;
    for (const waiter of waiting.splice(0)) waiter.reject(new Error("the stream ended"));
  };
  res.on("end", end);
  res.on("close", end);
  const next = () => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    if (ended) return Promise.reject(new Error("the stream ended"));
    return new Promise<SseMessage>((resolve, reject) => waiting.push({ resolve, reject }));
  };
  return {
    status: res.statusCode ?? 0,
    next,
    async rest() {
      const messages: SseMessage[] = [];
      for (;;) {
        try {
          messages.push(await next());
        } catch {
          return messages;
        }
      }
    },
    close: hangUp,
  };
}

/** A message block without data (a comment, a lone `retry:`) dispatches nothing, as in a browser. */
function parse(block: string): SseMessage | null {
  let event = "message";
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "id") id = value;
    else if (field === "data") data.push(value);
  }
  return data.length === 0 ? null : { event, id, data: data.join("\n") };
}
