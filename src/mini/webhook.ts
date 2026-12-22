import { createHmac } from "node:crypto";
export function sign(secret: string, id: string, time: number, body: Buffer) {
  return `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${time}.`)
    .update(body)
    .digest("base64")}`;
}

import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { z } from "zod";
import { ref } from "./schema.ts";
export const name = "orca.message.created";
const condition = z.strictObject({ context_ref: ref });
const endpoint = z.strictObject({ mode: z.literal("webhook"), url: z.string() });
export const remove = z.strictObject({
  name: z.literal(name),
  arguments: condition,
  delivery: endpoint,
});
export const subscribe = remove.extend({
  delivery: endpoint.extend({ secret: z.string() }),
  ttlMs: z.int().positive().nullish(),
  cursor: z.null().optional(),
});
export const events = [
  {
    name,
    description: "New message reference",
    delivery: ["webhook"],
    inputSchema: z.toJSONSchema(condition),
    payloadSchema: z.toJSONSchema(z.strictObject({ message_id: ref })),
  },
];
type Packet = { verification: boolean; body: Buffer; headers: Record<string, string> };
export type Network = {
  resolve: (host: string) => Promise<string[]>;
  send: (
    url: URL,
    ip: string,
    p: Packet,
    before: (peer: string, write?: () => void) => void,
    signal: AbortSignal,
  ) => Promise<{ status: number; body: Buffer }>;
};
export const network: Network = {
  resolve: async (host) => (await lookup(host, { all: true })).map((x) => x.address),
  send: (url, ip, p, before, signal) =>
    new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: "POST",
          headers: { ...p.headers, "Content-Length": p.body.length },
          signal,
          agent: false,
          family: 4,
          servername: url.hostname,
          rejectUnauthorized: true,
          lookup: (_h, _o, cb) => cb(null, ip, 4),
        },
        (res) => readResponse(res, p.verification).then(resolve, reject),
      );
      req.on("error", reject).once("socket", (socket) =>
        socket.once("secureConnect", () => {
          try {
            before(socket.remoteAddress ?? "", () => {
              req.end(p.body);
            });
          } catch (_error) {
            req.destroy(Error("denied"));
          }
        }),
      );
    }),
};
export function publicAddress(ip: string) {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    isIP(ip) === 4 &&
    a > 0 &&
    a < 224 &&
    ![10, 127].includes(a) &&
    !(a === 100 && b >= 64 && b < 128) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(
      a === 192 &&
      ([0, 168].includes(b) ||
        (b === 88 && c === 99) ||
        (b === 31 && c === 196) ||
        (b === 52 && c === 193) ||
        (b === 175 && c === 48))
    ) &&
    !(a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  );
}
export function readResponse(
  res: import("node:stream").Readable & { statusCode?: number },
  verification = false,
) {
  return new Promise<{ status: number; body: Buffer }>((resolve) => {
    if (!verification || res.statusCode === 410 || res.statusCode === 413) {
      res.on("error", () => {});
      res.destroy();
      resolve({ status: res.statusCode ?? 0, body: Buffer.alloc(0) });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    res
      // Headers arrived, but an incomplete body cannot verify a challenge.
      .on("error", () => resolve({ status: res.statusCode ?? 0, body: Buffer.alloc(0) }))
      .on("data", (b: Buffer) => {
        size += b.length;
        if (size > 4096) res.destroy(Error("oversize"));
        else chunks.push(b);
      })
      .on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
  });
}
