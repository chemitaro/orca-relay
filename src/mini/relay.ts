import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { deliveryErrorText, failureKind, redirect } from "./delivery.ts";
import { DisplaySizeError, envelope } from "./envelope.ts";
import { pendingIndex } from "./pending.ts";
import type { readLog } from "./reads.ts";
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const version = "2025-11-25";
export const versions = [version, "2025-06-18", "2025-03-26"];

import { dailyDefinitions, dailySchemas, dotLimit, post, tools } from "./schema.ts";
import { events, type Network, name, publicAddress, remove, sign, subscribe } from "./webhook.ts";

// Waits before the one re-send of an unread request and of a read request without a post.
const resendAfter = { unread: 180000, noPost: 600000 };
const token = () => randomBytes(24).toString("base64url");
export function authorized(local: boolean, h: IncomingHttpHeaders, key: string) {
  const value = local ? h.authorization?.match(/^Bearer ([^ ]+)$/i)?.[1] : h["x-relay-forwarder"];
  return typeof value === "string" && !!value && equal(value, key);
}
type Subscription = { id: string; url: string; secret: string };
export type Entry =
  | { cancel: string }
  | { cancelled: string }
  | { type: "cancel"; original?: string; id?: string }
  | { status: "cancelled" | "canceled" | "cancel"; id: string; original?: string }
  | {
      key: string;
      id: string;
      lines: string[];
      local: boolean;
      dotAt?: number;
      original?: string;
      reference?: string;
      reply_to?: string;
      delivery?: "notice" | "none";
    }
  | {
      id: string;
      status:
        | "unknown"
        | "notice_unknown"
        | "delivered"
        | "failed"
        | "undelivered"
        | "record_only"
        | "notice_failed"
        | "notice_delivered";
      first_failure?: string;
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
      verificationFailedAt: number;
      urlMatches: boolean;
      httpStatus?: number;
      errorClass?: string;
    }
  | {
      ttlMs?: number | null;
      refreshBefore?: number | null;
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
      nudge?: true;
    }
  | {
      original: string;
      resendAt: number;
      reason?: "no_post";
      subscriptionId?: string;
      httpStatus?: number;
      errorClass?: string;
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
  delivery: z.enum(["notice", "none"]).optional(),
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
  reads?: ReturnType<typeof readLog>,
) {
  let active = initial;
  const messages = new Map<string, string[]>(),
    roots = new Map<string, string>(),
    latest = new Map<string, string>(),
    receivers = new Map<string, string>(),
    seen = new Map<string, string>();
  const noticeRequests = new Set<string>();
  // Requests whose replies are only saved: no receiver, no default, no failure notice.
  const recordOnly = new Set<string>();
  const receipts = new Map<
    string,
    {
      message_id: string;
      saved: true;
      delivery: string;
      reason?: string;
      to?: string;
      first_failure?: string;
    }
  >();
  const pending = new Map<string, number>();
  const lastDot = new Map<string, string>();
  let lastNotice: number | undefined;
  const reported = new Set<string>();
  // Accepted requests that may still need their one re-send.
  const unread = new Map<string, number>();
  // Requests that may still need their one re-send for a missing post, by acceptance and last notice.
  const silent = new Map<string, { at: number; last: number }>();
  const opened = new Set<string>(reads?.opened);
  const startup = Date.now();
  let notifications: number[] = [];
  let lastPost: number | undefined;
  let postedSinceNotice = false;
  const discovery = pendingIndex();
  function record(entry: Entry) {
    discovery.record(entry);
    if ("status" in entry && ["cancel", "cancelled", "canceled"].includes(entry.status)) return;
    const sentAt =
      "webhookAt" in entry ? entry.webhookAt : "failedAt" in entry ? entry.failedAt : undefined;
    if (sentAt !== undefined && sentAt >= startup - 3600000) notifications.push(sentAt);
    if (
      "webhookAt" in entry &&
      entry.webhookAt >= startup - 86400000 &&
      !entry.answered &&
      !reported.has(entry.original) &&
      !pending.has(entry.original)
    )
      pending.set(entry.original, entry.webhookAt);
    if ("webhookAt" in entry && entry.id === entry.original)
      unread.set(entry.original, entry.webhookAt);
    // Rows from before this feature lack the mark, so an upgrade never nudges old requests.
    if ("webhookAt" in entry && entry.nudge)
      silent.set(entry.original, { at: entry.webhookAt, last: entry.webhookAt });
    if ("webhookAt" in entry || "resendAt" in entry) {
      const row = silent.get(entry.original);
      const at = "webhookAt" in entry ? entry.webhookAt : entry.resendAt;
      if (row) row.last = Math.max(row.last, at);
    }
    // The attempt row, written first, settles the request; the outcome row changes nothing.
    if (
      "resendAt" in entry &&
      (entry.reason === "no_post" ? silent : unread).delete(entry.original) &&
      entry.resendAt >= startup - 3600000
    )
      notifications.push(entry.resendAt);
    if ("stallAt" in entry) {
      lastNotice = entry.stallAt;
      postedSinceNotice = false;
      for (const root of entry.overdue) {
        pending.delete(root);
        reported.add(root);
      }
    }
    if ("key" in entry && !entry.local) {
      lastPost = entry.dotAt;
      if (entry.original) {
        lastDot.set(entry.original, entry.id);
        pending.delete(entry.original);
        reported.delete(entry.original);
      }
      postedSinceNotice = lastNotice !== undefined || pending.size > 0;
    }
    if ("status" in entry && !entry.status.startsWith("notice_")) {
      const row = receipts.get(entry.id);
      if (row) {
        row.delivery = entry.status;
        if ("to" in entry) row.to = entry.to;
        if ("first_failure" in entry) row.first_failure ??= entry.first_failure;
        row.reason =
          entry.status === "failed" || entry.status === "unknown"
            ? entry.error || "Orca delivery failed"
            : undefined;
      }
    }
    if ("key" in entry) {
      if (!entry.local && entry.original)
        receipts.set(entry.id, { message_id: entry.id, saved: true, delivery: "undelivered" });
      if (entry.original) {
        roots.set(entry.id, entry.original);
        if (entry.local && entry.original === entry.id && entry.delivery === "notice")
          noticeRequests.add(entry.id);
        if (entry.local && entry.original === entry.id && entry.delivery === "none")
          recordOnly.add(entry.id);
        if (entry.local && entry.original === entry.id && entry.reply_to)
          receivers.set(entry.id, entry.reply_to);
        if (entry.local && entry.original !== entry.id && entry.reply_to)
          latest.set(entry.original, entry.reply_to);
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
    return res;
  }
  function errorClass(error: unknown) {
    return error instanceof Error &&
      ["AbortError", "TimeoutError", "TypeError"].includes(error.name)
      ? error.name
      : "Error";
  }
  async function mail(
    id: string,
    to: string,
    subject: string,
    text: string,
    notice = false,
    redirected = false,
  ): Promise<boolean> {
    const target = { id, to, path: "orchestration" as const };
    try {
      await deliver(to, subject, text, notice);
    } catch (error) {
      const unknown = deliveryErrorText(error) === "Orca CLI timed out";
      log({
        ...target,
        status: unknown
          ? notice
            ? "notice_unknown"
            : "unknown"
          : notice
            ? "notice_failed"
            : "failed",
        error: deliveryErrorText(error),
        ...(!notice && !redirected && { first_failure: failureKind(error) }),
      });
      const original = roots.get(id);
      if (!notice && !redirected && original && receivers.has(original)) {
        const retry = redirect(error, to, latest.get(original), text);
        if (retry) return mail(id, retry.to, subject, retry.text, false, true);
      }
      return false;
    }
    log({ ...target, status: notice ? "notice_delivered" : "delivered" });
    return true;
  }
  async function checkStall(now = Date.now()) {
    if (!postedSinceNotice && lastNotice !== undefined && now - lastNotice < 1800000) return;
    const overdue = Array.from(pending)
      .filter(([, at]) => now - at >= 300000)
      .map(([r]) => r);
    if (!overdue.length) return;
    const id = token();
    const leftovers = postedSinceNotice;
    notifications = notifications.filter((at) => at > now - 3600000);
    const count = notifications.filter((at) => at <= now).length;
    const latest = lastPost === undefined ? "unknown" : new Date(lastPost).toISOString();
    const readAt = reads?.last();
    const lastRead = readAt === undefined ? "記録なし" : new Date(readAt).toISOString();
    const reason = leftovers
      ? "Dotの投稿後も未回答の依頼が残っています。"
      : "通知は受理されていますが、Dotから投稿がありません。以前はDot側で購読を解除し、再登録すると復旧しました。";
    log({ id, stallAt: now, overdue });
    await mail(
      id,
      "bot:CTO",
      leftovers ? "Dot｜未回答の依頼" : "Dot｜5分以上応答なし",
      `${reason}5分以上待機中の未報告分は${overdue.length}件です。直近60分の通知は${count}件、Dotの最終投稿は${latest}です。元依頼R（先頭20件）\n${overdue.slice(0, 20).join("\n")}\nDotが最後に読みに来た時刻：${lastRead}`,
      true,
    );
  }
  // The same request under a new event ID: Dot's start post is accepted only once per request.
  async function checkResend(now = Date.now()) {
    for (const [original, at] of unread) {
      if (now - at < resendAfter.unread) continue;
      if (now - at > 86400000 || opened.has(original) || discovery.refusal(original, original)) {
        unread.delete(original);
        continue;
      }
      if (!active) return;
      await resend(active, { original, resendAt: now });
    }
    for (const [original, { at, last }] of silent) {
      if (now - at > 86400000 || discovery.refusal(original, original)) {
        silent.delete(original);
        continue;
      }
      if (now - last < resendAfter.noPost || !opened.has(original)) continue;
      if (!active) return;
      await resend(active, { original, resendAt: now, reason: "no_post" });
    }
  }
  async function resend(s: Subscription, row: Extract<Entry, { resendAt: number }>) {
    const subscriptionId = s.id;
    log(row);
    try {
      const { status } = await notify(s, undefined, row.original);
      log({ ...row, subscriptionId, httpStatus: status });
    } catch (error) {
      log({ ...row, subscriptionId, errorClass: errorClass(error) });
    }
  }
  const queues = new Map<string, Promise<boolean>>();
  function enqueue(to: string, id: string, subject: string, text: string, notice = false) {
    const run = () => mail(id, to, subject, text, notice);
    const prior = queues.get(to);
    const job = prior ? prior.then(run, run) : run();
    queues.set(to, job);
    const clear = () => {
      if (queues.get(to) === job) queues.delete(to);
    };
    void job.then(clear, clear);
    return job;
  }
  class Rejection extends Error {}
  async function send(raw: unknown, local = true, background = false) {
    const p = local ? outgoing.parse(raw) : dailySchemas.post_message.parse(raw);
    if ("delivery" in p && p.kind !== "request") throw Error();
    if ("delivery" in p && p.delivery === "none" && p.reply_to) throw Error();
    if ("context_ref" in p && p.context_ref !== context)
      throw new Rejection("context_ref が一致しません。");
    const key = JSON.stringify([local, "request_ref" in p ? p.request_ref : p.client_msg_id]);
    const prior = seen.get(key);
    if (prior) {
      if ("start" in p && p.start) throw new Rejection("already_started");
      const original = !local && roots.get(prior);
      return { message_id: prior, duplicate: true, ...(original ? { original } : {}) };
    }
    if (local && !active) throw Error();
    const id = token();
    const first = p.text.split(/\r?\n/, 1)[0];
    const original = local && p.kind === "request" ? id : roots.get(first);
    if ("start" in p && p.start) {
      if (!original) throw new Rejection("unknown_request");
      const reason = discovery.refusal(original, first);
      if (reason) throw new Rejection(reason);
    }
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
      dotAt: local ? undefined : Date.now(),
      original,
      reply_to: "reply_to" in p ? p.reply_to : undefined,
      ...("delivery" in p && p.delivery ? { delivery: p.delivery } : {}),
    });
    if (!local) {
      const to = (original && receivers.get(original)) || fallback;
      if (original && recordOnly.has(original)) log({ id, status: "record_only" });
      else if (!to) log({ id, status: "undelivered" });
      else {
        let text = lines.join("\n");
        if (
          original &&
          noticeRequests.has(original) &&
          (p.kind === "progress" || p.kind === "result")
        ) {
          const body = p.text.slice(first.length).replace(/^\r?\n/, "");
          text = `${original} ${label} ${Buffer.byteLength(body)} bytes dot-send answer ${original}`;
        }
        const job = enqueue(to, id, `Dot｜${label} ${original ?? id}`, text).then(async (ok) => {
          if (ok || !fallback) return;
          const hint = original
            ? `依頼元は dot-send answer ${original} で確認できます。`
            : "元依頼は不明です。";
          await enqueue(
            fallback,
            id,
            "Dot｜配送失敗",
            `宛先 ${receipts.get(id)?.to ?? to} への配送を確認できません。発言 ${id}。${hint}`,
            true,
          );
        });
        if (background) void job.catch(() => console.error("Delivery log failed"));
        else await job;
      }
      return { message_id: id };
    }
    if (!original || !active) throw Error();
    const before = lastDot.get(original);
    const subscriptionId = active.id;
    let httpStatus: number;
    try {
      httpStatus = (await notify(active, undefined, id)).status;
    } catch (error) {
      log({ failed: id, failedAt: Date.now(), subscriptionId, errorClass: errorClass(error) });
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
      ...(id === original && { nudge: true as const }),
    });
    return { message_id: id };
  }
  function changeSubscription(
    next?: Subscription,
    ttlMs: number | null = null,
    refreshBefore: number | null = null,
  ) {
    const previous = active;
    const subscriptionId = next?.id ?? previous?.id;
    if (!subscriptionId) throw Error();
    save(next);
    active = next;
    log({
      subscription: !next ? "unsubscribe" : previous?.id === next.id ? "renew" : "subscribe",
      subscriptionAt: Date.now(),
      ttlMs,
      refreshBefore,
      subscriptionId,
      idChanged: previous?.id !== next?.id,
      urlChanged: previous?.url !== next?.url,
      secretChanged: previous?.secret !== next?.secret,
    });
  }
  const readCall = z.object({
    name: z.enum(["list_pending", "get_message", "get_receipts"]),
    arguments: z.record(z.string(), z.unknown()).optional().catch(undefined),
  });
  function noteRead(params: unknown, result?: unknown) {
    const { success, data } = readCall.safeParse(params);
    if (!success) return;
    const id = data.arguments?.[data.name === "get_message" ? "message_id" : "original"];
    // Only a request this relay knows is written, never raw input.
    const original = typeof id === "string" ? roots.get(id) : undefined;
    const { requests, messages: receipts } =
      (result as { structuredContent?: { requests?: []; messages?: [] } })?.structuredContent ?? {};
    if (result && data.name === "get_message" && original) opened.add(original);
    const count = result ? ((requests ?? receipts)?.length ?? 1) : 0;
    reads?.record({ readAt: Date.now(), tool: data.name, original, count, ok: !!result });
  }
  async function call(method: string, params: unknown) {
    let result: unknown;
    try {
      result = await dispatch(method, params);
      return result;
    } finally {
      if (method === "tools/call") noteRead(params, result);
    }
  }
  async function dispatch(method: string, params: unknown) {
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
        const challenge = token();
        let httpStatus: number | undefined;
        try {
          const res = await notify(s, challenge);
          httpStatus = res.status;
          if (
            httpStatus < 200 ||
            httpStatus >= 300 ||
            JSON.parse(res.body.toString()).challenge !== challenge
          )
            throw Error();
        } catch (error) {
          log({
            verificationFailedAt: Date.now(),
            urlMatches: active?.url === url,
            ...(httpStatus === undefined ? { errorClass: errorClass(error) } : { httpStatus }),
          });
          throw Error();
        }
        const refreshBefore = Date.now() + Math.min(p.ttlMs ?? 3600000, 3600000);
        changeSubscription(s, p.ttlMs ?? null, refreshBefore);
        return {
          id: s.id,
          refreshBefore: new Date(refreshBefore).toISOString(),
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
        if (t.name === "list_pending") {
          const { context_ref } = tools.list_pending.parse(t.arguments);
          if (context_ref !== context) throw Error();
          return report(discovery.list(Date.now()));
        }
        if (t.name === "get_receipts") {
          const { original } = tools.get_receipts.parse(t.arguments);
          if (roots.get(original) !== original) throw Error();
          const messages = Array.from(receipts.values())
            .filter((row) => roots.get(row.message_id) === original)
            .map((row) => ({ ...row }));
          return report({
            original,
            messages,
            note: "配送済みはOrcaが受理したことを示します。画面表示や担当が読んだかは分かりません。未配送は配送記録がない場合も含みます。record_onlyは記録だけに残す依頼への投稿で、配送しないのが正常です。",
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
            const result = await send(t.arguments, false, true);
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
    checkResend,
  };
}
