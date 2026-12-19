import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { envelope } from "./envelope.ts";
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const version = "2025-11-25";
export const versions = [version, "2025-06-18", "2025-03-26"];

import { dailyDefinitions, dailySchemas, post, tools } from "./schema.ts";
import { events, type Network, name, publicAddress, remove, sign, subscribe } from "./webhook.ts";

const token = () => randomBytes(24).toString("base64url");
export function authorized(local: boolean, h: IncomingHttpHeaders, key: string) {
  const value = local ? h.authorization?.match(/^Bearer ([^ ]+)$/i)?.[1] : h["x-relay-forwarder"];
  return typeof value === "string" && !!value && equal(value, key);
}
type Subscription = { id: string; url: string; secret: string };
export type Entry =
  | { key: string; id: string; lines: string[]; local: boolean }
  | { received: string[] }
  | { failed: string };
const outgoing = post
  .pick({ client_msg_id: true, text: true, reply_ref: true })
  .extend({ kind: z.enum(["request", "answer", "message"]) });
const content = (lines: string[]) => ({ content: lines.map((text) => ({ type: "text", text })) });
export function mini(
  context: string,
  wake: () => Promise<void>,
  append: (entry: Entry) => void,
  net: Network,
  initial?: Subscription,
  save: (s?: Subscription) => void = () => {},
) {
  let active = initial;
  const messages = new Map<string, string[]>(),
    pending = new Set<string>(),
    seen = new Map<string, string>();
  function record(entry: Entry) {
    if ("failed" in entry) pending.delete(entry.failed);
    else if ("received" in entry) {
      for (const id of entry.received) pending.delete(id);
    } else if ("key" in entry) {
      seen.set(entry.key, entry.id);
      messages.set(entry.id, entry.lines);
      if (!entry.local) pending.add(entry.id);
    }
  }
  function log(entry: Entry) {
    append(entry);
    record(entry);
  }
  async function notify(s: Subscription, challenge?: string, message_id?: string) {
    const url = new URL(s.url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port)
      throw Error();
    const ip = (await net.resolve(url.hostname)).find(publicAddress);
    if (!ip) throw Error();
    const eventId = token(),
      time = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify(
        challenge
          ? { type: "verification", challenge }
          : {
              eventId,
              name,
              timestamp: new Date().toISOString(),
              data: { message_id },
              cursor: null,
            },
      ),
    );
    const headers = {
      "Content-Type": "application/json",
      "webhook-id": eventId,
      "webhook-timestamp": String(time),
      "X-MCP-Subscription-Id": s.id,
      "webhook-signature": sign(s.secret, eventId, time, body),
    };
    const res = await net.send(
      url,
      ip,
      { body, headers, verification: !!challenge },
      (peer, write) => {
        if (peer !== ip) throw Error();
        write?.();
      },
      AbortSignal.timeout(10000),
    );
    if (
      res.status < 200 ||
      res.status >= 300 ||
      (challenge && JSON.parse(res.body.toString()).challenge !== challenge)
    )
      throw Error();
  }
  async function send(raw: unknown, local = true) {
    const p = local ? outgoing.parse(raw) : dailySchemas.post_message.parse(raw);
    if ("context_ref" in p && p.context_ref !== context) throw Error();
    const key = JSON.stringify([local, "request_ref" in p ? p.request_ref : p.client_msg_id]);
    const prior = seen.get(key);
    if (prior) return { message_id: prior, duplicate: true };
    if (local && !active) throw Error();
    const id = token();
    const { lines } = envelope(
      !local,
      id,
      p,
      "estimate_at" in p && typeof p.estimate_at === "string" ? p.estimate_at : undefined,
    );
    log({ key, id, lines, local });
    try {
      if (local && active) await notify(active, undefined, id);
      else await wake();
    } catch {
      log({ failed: id });
      throw Error();
    }
    return { message_id: id };
  }
  async function call(method: string, params: unknown) {
    switch (method) {
      case "initialize": {
        const { protocolVersion: v } = z.object({ protocolVersion: z.string() }).parse(params);
        return {
          protocolVersion: versions.includes(v) ? v : versions[0],
          serverInfo: { name: "relay", version: "mini" },
          capabilities: { tools: {}, events: {} },
        };
      }
      case "ping":
        return {};
      case "events/list":
        return { events };
      case "events/unsubscribe": {
        const p = remove.parse(params);
        if (p.arguments.context_ref !== context || p.delivery.url !== active?.url) throw Error();
        save();
        active = undefined;
        return {};
      }
      case "events/subscribe": {
        const p = subscribe.parse(params);
        const { secret, url } = p.delivery,
          bytes = Buffer.from(secret.slice(6), "base64");
        if (
          p.arguments.context_ref !== context ||
          bytes.length < 24 ||
          bytes.length > 64 ||
          secret !== `whsec_${bytes.toString("base64")}`
        )
          throw Error();
        const s = { id: active?.url === url ? active.id : token(), secret, url };
        await notify(s, token());
        save(s);
        active = s;
        return {
          id: s.id,
          refreshBefore: new Date(Date.now() + Math.min(p.ttlMs ?? 3600000, 3600000)).toISOString(),
          cursor: null,
          truncated: false,
        };
      }
      case "tools/list":
        return {
          tools: dailyDefinitions,
        };
      case "tools/call": {
        const t = z.object({ name: z.string(), arguments: z.unknown() }).parse(params);
        if (t.name === "post_message")
          return content([JSON.stringify(await send(t.arguments, false))]);
        if (t.name === "get_message") {
          const id = tools.get_message.parse(t.arguments).message_id;
          const lines = messages.get(id);
          if (lines?.[0].startsWith("Orca "))
            return { ...content(lines), structuredContent: { message_id: id } };
        }
      }
    }
    throw Error();
  }
  return {
    call,
    send,
    record,
    receive() {
      const received = [...pending];
      const text = received.map((id) => messages.get(id)?.join("\n")).join("\n");
      if (received.length) log({ received });
      return text;
    },
  };
}
