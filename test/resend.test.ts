import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readLog } from "../src/mini/reads.ts";
import { type Entry, mini } from "../src/mini/relay.ts";

const due = 180000;
const silent = 600000;

async function setup(t: TestContext, extra: object = {}) {
  const dir = mkdtempSync("../.workbench/tests/resend-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log: Entry[] = [];
  const mails: string[] = [];
  const sent: { event: string; message: string }[] = [];
  const net = { status: 200 };
  const subscription = {
    id: "subscription",
    url: "https://dot.invalid/",
    secret: `whsec_${randomBytes(32).toString("base64")}`,
  };
  function start() {
    const relay = mini(
      "demo",
      async (_to, _subject, text) => void mails.push(text),
      (entry) => log.push(JSON.parse(JSON.stringify(entry))),
      {
        resolve: async () => [[11, 1, 1, 1].join(".")],
        send: async (_url, _ip, { headers, body }) => {
          const data = JSON.parse(body.toString());
          assert.equal(headers["webhook-id"], data.eventId);
          sent.push({ event: data.eventId, message: data.data.message_id });
          if (!net.status) throw Error("private diagnostic");
          return { status: net.status, body: Buffer.alloc(0) };
        },
      },
      subscription,
      undefined,
      undefined,
      readLog(join(dir, "mini-reads.jsonl")),
    );
    for (const entry of log.slice()) relay.record(entry);
    return relay;
  }
  const relay = start();
  const request = { kind: "request", client_msg_id: "a", text: "private body", ...extra };
  const id = (await relay.send(request)).message_id;
  const accepted = log.find((e) => "webhookAt" in e);
  assert(accepted && "webhookAt" in accepted);
  const at = accepted.webhookAt;
  const resends = () => log.filter((e) => "resendAt" in e);
  return { relay, start, log, mails, sent, net, id, at, resends };
}
const call = (relay: ReturnType<typeof mini>, name: string, args: object) =>
  relay.call("tools/call", { name, arguments: args });

test("an unread request is notified again once, 3 minutes after acceptance", async (t) => {
  const { relay, sent, id, at, resends } = await setup(t);
  await call(relay, "list_pending", { context_ref: "demo" });
  await relay.checkResend(at + due - 1);
  assert.equal(sent.length, 1);
  await Promise.all([relay.checkResend(at + due), relay.checkResend(at + due)]);
  assert.equal(sent.length, 2);
  await relay.checkResend(at + 600000);
  await relay.checkResend(at + 1200000);
  assert.deepEqual(
    sent.map((x) => x.message),
    [id, id],
  );
  assert.notEqual(sent[0].event, sent[1].event);
  assert.deepEqual(resends(), [
    { original: id, resendAt: at + due },
    { original: id, resendAt: at + due, subscriptionId: "subscription", httpStatus: 200 },
  ]);
});

test("a read, posted, answered or cancelled request is not notified again", async (t) => {
  const post = (kind: string) => (relay: ReturnType<typeof mini>, id: string) =>
    call(relay, "post_message", { request_ref: kind, kind, text: `${id}\n本文` });
  for (const settle of [
    (relay: ReturnType<typeof mini>, id: string) => call(relay, "get_message", { message_id: id }),
    post("progress"),
    post("result"),
    async (_: ReturnType<typeof mini>, id: string, log: Entry[]) => void log.push({ cancel: id }),
  ]) {
    const { relay, start, sent, log, id, at, resends } = await setup(t);
    await settle(relay, id, log);
    const last = log.at(-1);
    if (last && "cancel" in last) relay.record(last);
    await relay.checkResend(at + due);
    await start().checkResend(at + due);
    assert.equal(sent.length, 1);
    assert.deepEqual(resends(), []);
  }
});

test("a restart keeps a due re-send and never repeats one, even without its outcome", async (t) => {
  const { start, sent, log, at, resends } = await setup(t);
  await start().checkResend(at + due);
  assert.equal(sent.length, 2);
  await start().checkResend(at + due * 2);
  log.splice(log.indexOf(resends()[1]), 1);
  await start().checkResend(at + due * 2);
  assert.equal(sent.length, 2);
});

test("a failed re-send is recorded without diagnostics and not looped", async (t) => {
  for (const status of [503, 0]) {
    const { relay, start, sent, net, at, resends } = await setup(t);
    net.status = status;
    await relay.checkResend(at + due);
    await relay.checkResend(at + due * 2);
    await start().checkResend(at + due * 2);
    assert.equal(sent.length, 2);
    assert.equal(resends().length, 2);
    assert.partialDeepStrictEqual(
      resends()[1],
      status ? { httpStatus: 503 } : { errorClass: "Error" },
    );
    assert.doesNotMatch(JSON.stringify(resends()), /private/);
  }
});

test("supplements, day-old requests and a missing subscription send nothing", async (t) => {
  const { relay, start, sent, log, id, at, resends } = await setup(t);
  await start().checkResend(at + 86400001);
  assert.equal(sent.length, 1);
  await call(relay, "get_message", { message_id: id });
  await relay.send({ kind: "message", client_msg_id: "b", text: `${id}\n補足` });
  await relay.checkResend(at + due * 2);
  assert.equal(sent.length, 2);
  log.push({ id: "other", original: "other", webhookAt: at, answered: false });
  const next = start();
  await next.call("events/unsubscribe", {
    name: "orca.message.created",
    arguments: { context_ref: "demo" },
    delivery: { mode: "webhook", url: "https://dot.invalid/" },
  });
  await next.checkResend(at + due);
  assert.equal(sent.length, 2);
  assert.deepEqual(resends(), []);
});

test("a re-send neither delays nor clears the stall notice", async (t) => {
  const { relay, mails, id, at } = await setup(t);
  await relay.checkResend(at + due);
  await relay.checkStall(at + 299999);
  assert.equal(mails.length, 0);
  await relay.checkStall(at + 300000);
  assert.equal(mails.length, 1);
  assert.match(mails[0], new RegExp(`Dotから投稿がありません.*通知は2件.*${id}`, "s"));
  await relay.checkResend(at + due * 2);
  await relay.checkStall(at + 3000000);
  assert.equal(mails.length, 1);
});

const read = (relay: ReturnType<typeof mini>, id: string) =>
  call(relay, "get_message", { message_id: id });
const post = (relay: ReturnType<typeof mini>, kind: string, id: string) =>
  call(relay, "post_message", { request_ref: kind, kind, text: `${id}\n本文` });

test("a read request without a post is notified again once, 10 minutes after acceptance", async (t) => {
  const { relay, start, sent, log, id, at, resends } = await setup(t);
  await read(relay, id);
  await relay.checkResend(at + silent - 1);
  assert.equal(sent.length, 1);
  await Promise.all([relay.checkResend(at + silent), relay.checkResend(at + silent)]);
  await relay.checkResend(at + silent * 3);
  assert.deepEqual(
    sent.map((x) => x.message),
    [id, id],
  );
  assert.notEqual(sent[0].event, sent[1].event);
  const row = { original: id, resendAt: at + silent, reason: "no_post" };
  assert.deepEqual(resends(), [row, { ...row, subscriptionId: "subscription", httpStatus: 200 }]);
  await start().checkResend(at + silent * 3);
  log.splice(log.indexOf(resends()[1]), 1);
  await start().checkResend(at + silent * 3);
  assert.equal(sent.length, 2);
});

test("any post or a cancellation stops the no-post re-send, also after a restart", async (t) => {
  for (const kind of ["progress", "question", "result", "cancel"]) {
    const { relay, start, sent, log, id, at } = await setup(t);
    await read(relay, id);
    if (kind === "cancel") {
      log.push({ cancel: id });
      relay.record({ cancel: id });
    } else await post(relay, kind, id);
    await relay.checkResend(at + silent);
    await start().checkResend(at + silent);
    assert.equal(sent.length, 1, kind);
  }
});

test("a request re-sent while unread gets one no-post re-send after it is read", async (t) => {
  const { relay, start, sent, id, at, resends } = await setup(t);
  await relay.checkResend(at + due);
  await relay.checkResend(at + due + silent);
  assert.equal(sent.length, 2);
  await read(relay, id);
  await relay.checkResend(at + due + silent - 1);
  await start().checkResend(at + due + silent - 1);
  assert.equal(sent.length, 2);
  await start().checkResend(at + due + silent);
  await start().checkResend(at + due + silent * 2);
  assert.equal(sent.length, 3);
  assert.equal(resends().length, 4);
});

test("an accepted supplement restarts the 10 minutes", async (t) => {
  const { relay, sent, log, id, at } = await setup(t);
  await read(relay, id);
  const later = { id: "s", original: id, webhookAt: at + 300000, answered: false };
  log.push(later);
  relay.record(later);
  await relay.checkResend(at + silent);
  assert.equal(sent.length, 1);
  await relay.checkResend(at + 300000 + silent);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].message, id);
});

test("requests accepted before this feature or over a day ago get no no-post re-send", async (t) => {
  const { relay, start, sent, log, id, at } = await setup(t);
  await read(relay, id);
  await start().checkResend(at + 86400001);
  const accepted = log.find((e) => "webhookAt" in e);
  assert(accepted && "webhookAt" in accepted);
  delete accepted.nudge;
  await start().checkResend(at + silent);
  assert.equal(sent.length, 1);
});

test("a no-post re-send waits for a subscription, and its failure is not looped", async (t) => {
  const { relay, start, sent, net, id, at, resends } = await setup(t);
  await read(relay, id);
  const next = start();
  await next.call("events/unsubscribe", {
    name: "orca.message.created",
    arguments: { context_ref: "demo" },
    delivery: { mode: "webhook", url: "https://dot.invalid/" },
  });
  await next.checkResend(at + silent);
  assert.deepEqual(resends(), []);
  net.status = 503;
  await relay.checkResend(at + silent);
  await relay.checkResend(at + silent * 2);
  assert.equal(sent.length, 2);
  assert.partialDeepStrictEqual(resends()[1], { reason: "no_post", httpStatus: 503 });
});

test("only one start post passes after a no-post re-send", async (t) => {
  const { relay, id, at } = await setup(t);
  await read(relay, id);
  await relay.checkResend(at + silent);
  const begin = (ref: string) =>
    call(relay, "post_message", {
      request_ref: ref,
      kind: "progress",
      start: true,
      text: `${id}\n着手します`,
    });
  assert.partialDeepStrictEqual(await begin("one"), { structuredContent: { status: "saved" } });
  assert.partialDeepStrictEqual(await begin("two"), {
    structuredContent: { status: "rejected", reason: "already_started" },
  });
});

test("a record-only request is re-sent like any other", async (t) => {
  const { relay, start, sent, mails, id, at } = await setup(t, { delivery: "none" });
  await relay.checkResend(at + due);
  await read(relay, id);
  await start().checkResend(at + due + silent);
  assert.deepEqual(
    sent.map((x) => x.message),
    [id, id, id],
  );
  await post(relay, "result", id);
  assert.deepEqual(mails, []);
});
