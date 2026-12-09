import { createServer, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { networkFailure } from "../src/network.ts";

describe("networkFailure", () => {
  it("names the socket error of a request whose connection the server reset", async () => {
    const server = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const error = await fetch(`http://127.0.0.1:${port}`).catch((caught: unknown) => caught);

      expect(networkFailure(error)).toBe("ECONNRESET");
    } finally {
      server.close();
    }
  });

  it("leaves errors that carry a response to be reported in full", () => {
    expect(networkFailure(new Error("GitHub API error (HTTP 502): no data returned"))).toBeUndefined();
    expect(networkFailure(new TypeError("cannot read properties of undefined"))).toBeUndefined();
  });
});
