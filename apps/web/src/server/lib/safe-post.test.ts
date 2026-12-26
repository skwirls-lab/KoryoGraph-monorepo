import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guardedLookup, isInternalAddress, safePost } from "./safe-post";

let hits = 0;
const server = createServer((req, res) => { hits += 1; req.resume(); res.statusCode = 204; res.end(); });
beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)));
afterAll(() => { server.close(); });
const port = () => (server.address() as AddressInfo).port;

describe("outbound webhook guard", () => {
  it("knows internal addresses, including mapped and metadata ones", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.31.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "not-an-ip"]) expect(isInternalAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isInternalAddress(ip), ip).toBe(false);
  });
  it("refuses a public name that resolves to a private address, without connecting", async () => {
    const rebinding = guardedLookup((_h, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]));
    await expect(safePost(`http://hooks.example.com:${port()}/x`, "{}", {}, { guard: true, lookup: rebinding })).rejects.toThrow(/private address/);
    await expect(safePost(`http://127.0.0.1:${port()}/x`, "{}", {}, { guard: true })).rejects.toThrow(/private address/);
    expect(hits).toBe(0);
  });
  it("delivers when the destination is allowed", async () => {
    expect(await safePost(`http://127.0.0.1:${port()}/x`, "{}", {}, { guard: false })).toBe(204);
    expect(hits).toBe(1);
  });
});
