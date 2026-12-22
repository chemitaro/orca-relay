import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { deliveryErrorText } from "./delivery.ts";
import { DisplaySizeError, envelope } from "./envelope.ts";
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const version = "2025-11-25";
export const versions = [version, "2025-06-18", "2025-03-26"];

import { dailyDefinitions, dailySchemas, dotLimit, post, tools } from "./schema.ts";
import { events, type Network, name, publicAddress, remove, sign, subscribe } from "./webhook.ts";

const token = () => randomBytes(24).toString("base64url");
export function authorized(local: boolean, h: IncomingHttpHeaders, key: string) {
  const value = local ? h.authorization?.match(/^Bearer ([^ ]+)$/i)?.[1] : h["x-relay-forwarder"];
  return typeof value === "string" && !!value && equal(value, key);
}
type Subscription = { id: string; url: string; secret: string };
export type Entry =
  | {
      key: string;
      id: string;
      lines: string[];
      local: boolean;
      original?: string;
      reference?: string;
      reply_to?: string;
    }
  | {
      id: string;
      status: "delivered" | "failed" | "undelivered" | "notice_failed" | "notice_delivered";
      to?: string;
      path?: "orchestration";
      error?: string;
    }
  | {
      failed: string;
      failedAt?: number;
      httpStatus?: number;
      errorClass?: string;
      subscriptionId?: string;
    }
  | {
      subscription: "subscribe" | "renew" | "unsubscribe";
      subscriptionAt: number;
      subscriptionId: string;
      idChanged: boolean;
      urlChanged: boolean;
      secretChanged: boolean;
    }
  | {
      id: string;
      original: string;
      webhookAt: number;
      httpStatus?: number;
      subscriptionId?: string;
      answered: boolean;
    }
  | { id: string; stallAt: number; overdue: string[] };
export const receiver = z.union([
  z.string().regex(/^bot:[^\s\p{Cc}](?:[^\p{Cc}\p{Zl}\p{Zp}]*[^\s\p{Cc}])?$/u),
  z.string().regex(/^term_[a-zA-Z0-9_-]+$/),
  z.string().regex(/^orca_session_id:[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/),
]);
const outgoing = post.pick({ client_msg_id: true, text: true, reply_ref: true }).extend({
  text: post.shape.text.refine((value) => Buffer.byteLength(value) <= 8192),
  reply_to: receiver.optional(),
  kind: z.enum(["request", "answer", "message"]),
});
const content = (lines: string[]) => ({ content: lines.map((text) => ({ type: "text", text })) });
function report(structuredContent: object) {
  return { ...content([JSON.stringify(structuredContent)]), structuredContent };
}
function rejectPost(reason: string, details: object = {}) {
  return {
    ...report({
      status: "rejected",
      saved: false,
      reason,
      ...details,
      note: "今回は保存していません。修正して再送できます。",
    }),
    isError: true,
  };
}
export function mini(
  context: string,
  deliver: (to: string, subject: string, text: string, notice?: boolean) => Promise<void>,
  append: (entry: Entry) => void,
  net: Network,
  initial?: Subscription,
  save: (s?: Subscription) => void = () => {},
  fallback?: string,
) {
  let active = initial;
  const messages = new Map<string, string[]>(),
    roots = new Map<string, string>(),
    receivers = new Map<string, string>(),
    seen = new Map<string, string>();
  const receipts = new Map<
    string,
    { message_id: string; saved: true; delivery: string; reason?: string }
  >();
  const pending = new Map<string, number>();
  const lastDot = new Map<string, string>();
  let lastNotice: number | undefined;
  const reported = new Set<string>();
  function record(entry: Entry) {
    if ("webhookAt" in entry && !entry.answered && !pending.has(entry.original))
      pending.set(entry.original, entry.webhookAt);
    if ("stallAt" in entry) {
      lastNotice = entry.stallAt;
      for (const root of entry.overdue) reported.add(root);
    }
    if ("key" in entry && !entry.local && entry.original) {
      lastDot.set(entry.original, entry.id);
      if (pending.delete(entry.original) && lastNotice !== undefined) {
        // A reply ends this incident. Do not alert again for its old backlog.
        pending.clear();
        reported.clear();
        lastNotice = undefined;
      }
    }
    if ("status" in entry && !entry.status.startsWith("notice_")) {
      const row = receipts.get(entry.id);
      if (row) {
        row.delivery = entry.status;
        row.reason = entry.status === "failed" ? entry.error || "Orca delivery failed" : undefined;
      }
    }
    if ("key" in entry) {
      if (!entry.local && entry.original)
        receipts.set(entry.id, { message_id: entry.id, saved: true, delivery: "undelivered" });
      if (entry.original) {
        roots.set(entry.id, entry.original);
        if (entry.local && entry.original === entry.id && entry.reply_to)
          receivers.set(entry.id, entry.reply_to);
      }
      seen.set(entry.key, entry.id);
      // Keep the routing line in the log for dot-send answer, but omit it from the v3 body.
      const lines = entry.lines.slice();
      if (entry.local && entry.reference)
        lines[3] = lines[3].slice(entry.reference.length).replace(/^\r?\n/, "");
      messages.set(entry.id, lines);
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
    if (!challenge) return res.status;
    if (
      res.status < 200 ||
      res.status >= 300 ||
      (challenge && JSON.parse(res.body.toString()).challenge !== challenge)
    )
      throw Error();
    return res.status;
  }
  async function mail(id: string, to: string, subject: string, text: string, notice = false) {
    const target = { id, to, path: "orchestration" as const };
    try {
      await deliver(to, subject, text, notice);
    } catch (error) {
      log({
        ...target,
        status: notice ? "notice_failed" : "failed",
        error: deliveryErrorText(error),
      });
      return false;
    }
    log({ ...target, status: notice ? "notice_delivered" : "delivered" });
    return true;
  }
  async function checkStall(now = Date.now()) {
    if (lastNotice !== undefined && now - lastNotice < 1800000) return;
    const overdue = Array.from(pending)
      .filter(([root, at]) => !reported.has(root) && now - at >= 300000)
      .map(([r]) => r);
    if (!overdue.length) return;
    const id = token();
    log({ id, stallAt: now, overdue });
    await mail(
      id,
      "bot:CTO",
      "Dot｜5分以上応答なし",
      `通知は受理されていますが、Dotから5分以上投稿がない未報告の依頼が${overdue.length}件あります。以前はDot側で購読を解除し、再登録すると復旧しました。元依頼R（先頭20件）\n${overdue.slice(0, 20).join("\n")}`,
      true,
    );
  }
  class Rejection extends Error {}
  async function send(raw: unknown, local = true) {
    const p = local ? outgoing.parse(raw) : dailySchemas.post_message.parse(raw);
    if ("context_ref" in p && p.context_ref !== context)
      throw new Rejection("context_ref が一致しません。");
    const key = JSON.stringify([local, "request_ref" in p ? p.request_ref : p.client_msg_id]);
    const prior = seen.get(key);
    if (prior) {
      const original = !local && roots.get(prior);
      return { message_id: prior, duplicate: true, ...(original ? { original } : {}) };
    }
    if (local && !active) throw Error();
    const id = token();
    const first = p.text.split(/\r?\n/, 1)[0];
    const original = local && p.kind === "request" ? id : roots.get(first);
    const reference = local && p.kind !== "request" ? first : undefined;
    if (reference !== undefined && (!original || !p.text.slice(first.length).trim())) throw Error();
    if (local && p.kind === "answer" && !messages.get(first)?.[1]?.startsWith("Dot｜質問｜"))
      throw Error();
    const { lines, label } = prepare();
    function prepare() {
      try {
        return envelope(
          !local,
          id,
          p,
          "estimate_at" in p && typeof p.estimate_at === "string" ? p.estimate_at : undefined,
          original,
          p.kind === "answer" ? reference : undefined,
        );
      } catch (error) {
        if (local) throw error;
        throw new Rejection(
          error instanceof DisplaySizeError
            ? error.message
            : "種類・本文の制御文字・予定時刻を確認してください。",
        );
      }
    }
    log({
      key,
      id,
      lines,
      reference,
      local,
      original,
      reply_to: "reply_to" in p && p.kind === "request" ? p.reply_to : undefined,
    });
    if (!local) {
      const to = (original && receivers.get(original)) || fallback;
      if (!to) log({ id, status: "undelivered" });
      else if (
        !(await mail(id, to, `Dot｜${label} ${original ?? id}`, lines.join("\n"))) &&
        fallback
      ) {
        const hint = original
          ? `依頼元は dot-send answer ${original} で確認できます。`
          : "元依頼は不明です。";
        await mail(
          id,
          fallback,
          "Dot｜配送失敗",
          `宛先 ${to} への配送に失敗しました。発言 ${id}。${hint}`,
          true,
        );
      }
      return { message_id: id };
    }
    if (!original || !active) throw Error();
    const before = lastDot.get(original);
    const subscriptionId = active.id;
    let httpStatus: number;
    try {
      httpStatus = await notify(active, undefined, id);
    } catch (error) {
      const errorClass =
        error instanceof Error && ["AbortError", "TimeoutError", "TypeError"].includes(error.name)
          ? error.name
          : "Error";
      log({ failed: id, failedAt: Date.now(), subscriptionId, errorClass });
      throw Error();
    }
    if (httpStatus < 200 || httpStatus >= 300) {
      log({ failed: id, failedAt: Date.now(), subscriptionId, httpStatus });
      throw Error();
    }
    log({
      id,
      original,
      subscriptionId,
      httpStatus,
      webhookAt: Date.now(),
      answered: lastDot.get(original) !== before,
    });
    return { message_id: id };
  }
  function changeSubscription(next?: Subscription) {
    const previous = active;
    const subscriptionId = next?.id ?? previous?.id;
    if (!subscriptionId) throw Error();
    save(next);
    active = next;
    log({
      subscription: !next ? "unsubscribe" : previous?.id === next.id ? "renew" : "subscribe",
      subscriptionAt: Date.now(),
      subscriptionId,
      idChanged: previous?.id !== next?.id,
      urlChanged: previous?.url !== next?.url,
      secretChanged: previous?.secret !== next?.secret,
    });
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
        changeSubscription();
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
        changeSubscription(s);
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
        if (t.name === "get_receipts") {
          const { original } = tools.get_receipts.parse(t.arguments);
          if (roots.get(original) !== original) throw Error();
          const messages = Array.from(receipts.values())
            .filter((row) => roots.get(row.message_id) === original)
            .map((row) => ({ ...row }));
          return report({
            original,
            messages,
            note: "配送済みはOrcaが受理したことを示します。画面表示や担当が読んだかは分かりません。未配送は配送記録がない場合も含みます。",
          });
        }
        if (t.name === "post_message") {
          const text = z.object({ text: z.string() }).safeParse(t.arguments);
          const bytes = text.success ? Buffer.byteLength(text.data.text) : 0;
          if (bytes > dotLimit)
            return rejectPost(`本文${bytes}バイト、上限は${dotLimit}バイトです。`, {
              bytes,
              limit: dotLimit,
            });
          if (!dailySchemas.post_message.safeParse(t.arguments).success)
            return rejectPost(
              "投稿形式が不正です。必須項目、ID（1〜256文字）、空の本文、種類、予定時刻を確認してください。",
            );
          try {
            const result = await send(t.arguments, false);
            return report({
              ...result,
              original: roots.get(result.message_id) ?? null,
              saved: true,
              status: "duplicate" in result ? "duplicate" : "saved",
            });
          } catch (error) {
            if (error instanceof Rejection) return rejectPost(error.message);
            return {
              ...report({
                saved: null,
                note: "保存結果を確認できません。再送せずget_receiptsで確認してください。",
              }),
              isError: true,
            };
          }
        }
        if (t.name === "get_message") {
          const id = tools.get_message.parse(t.arguments).message_id;
          const lines = messages.get(id);
          if (lines?.[0].startsWith("Orca｜") || lines?.[0].startsWith("Orca "))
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
    checkStall,
  };
}
