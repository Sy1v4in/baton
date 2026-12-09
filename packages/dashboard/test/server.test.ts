import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { describe, expect, it } from "vitest";
import { dashboard, newRun } from "./helpers.ts";

/** An IPv4 address of this machine that is not loopback, if it has one. */
function externalAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((address) => address !== undefined && address.family === "IPv4" && !address.internal)?.address;
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

describe("dashboard server", () => {
  it("listens on 127.0.0.1", async () => {
    const server = await dashboard();

    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    expect(await connects("127.0.0.1", server.port)).toBe(true);
  });

  it.skipIf(externalAddress() === undefined)("cannot be reached on this machine's network address", async () => {
    const server = await dashboard();

    expect(await connects(externalAddress() as string, server.port)).toBe(false);
  });

  it("serves a request addressed to localhost on its port", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get("/api/runs/acme/menu/MEN-1/1", { host: `localhost:${server.port}` });

    expect(response.status).toBe(200);
  });

  it.each([
    ["another host", () => "evil.example"],
    ["another host on the same port", (port: number) => `evil.example:${port}`],
    ["the loopback address on another port", (port: number) => `127.0.0.1:${port + 1}`],
  ])("refuses a request whose Host header names %s", async (_, host) => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get("/api/runs/acme/menu/MEN-1/1", { host: host(server.port) });

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("acme/menu");
  });

  it("refuses a request without a Host header", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get("/api/runs/acme/menu/MEN-1/1", { host: "" });

    expect(response.ok).toBe(false);
    expect(await response.text()).not.toContain("acme/menu");
  });

  it("refuses any method that could change something", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await fetch(`${server.url}/api/runs/acme/menu/MEN-1/1`, { method: "DELETE" });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers 400 for a path that is not valid percent-encoding", async () => {
    const server = await dashboard();

    const response = await server.get("/api/runs/acme/menu/%E0%A4%A/1");

    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty("error");
  });

  it("answers 404 for an unknown API endpoint", async () => {
    const server = await dashboard();

    const response = await server.get("/api/nothing");

    expect(response.status).toBe(404);
    expect(await response.json()).toHaveProperty("error");
  });
});
