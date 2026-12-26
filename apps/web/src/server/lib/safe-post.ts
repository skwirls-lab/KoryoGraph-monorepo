import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// Addresses a customer-supplied URL must never reach: loopback, private, link-local (cloud metadata), CGNAT, multicast…
const internal = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) internal.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) internal.addSubnet(net, bits, "ipv6");

export function isInternalAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return isInternalAddress(mapped);
  const family = isIP(ip);
  return family === 0 || internal.check(ip, family === 6 ? "ipv6" : "ipv4");
}

type Resolve = (host: string, cb: (err: NodeJS.ErrnoException | null, addrs: LookupAddress[]) => void) => void;

/**
 * DNS lookup used by the connection itself, so the address that is checked is the address that is dialled. A name
 * that passes a pre-check and then resolves somewhere internal (DNS rebinding) is refused here.
 */
export function guardedLookup(resolve: Resolve = (h, cb) => dnsLookup(h, { all: true }, cb)): LookupFunction {
  return (host, options, callback) => {
    resolve(host, (err, addrs) => {
      if (err) return callback(err, "", 0);
      const bad = addrs.find((a) => isInternalAddress(a.address));
      const first = addrs[0];
      if (bad || !first) return callback(Object.assign(new Error(bad ? `refused: ${host} resolves to a private address` : `no address for ${host}`), { code: "EREFUSED" }), "", 0);
      if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addrs);
      else callback(null, first.address, first.family);
    });
  };
}

/** POST to a customer-supplied URL. `guard` (production) refuses internal addresses; redirects are never followed. */
export function safePost(url: string, body: string, headers: Record<string, string>, opts: { guard: boolean; timeoutMs?: number; lookup?: LookupFunction }): Promise<number> {
  const u = new URL(url);
  if (opts.guard && isIP(u.hostname.replace(/^\[|\]$/g, "")) && isInternalAddress(u.hostname.replace(/^\[|\]$/g, ""))) return Promise.reject(new Error("refused: private address"));
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, {
      method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, timeout: opts.timeoutMs ?? 10_000,
      ...(opts.guard ? { lookup: opts.lookup ?? guardedLookup() } : {}),
    }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(body);
  });
}
