import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { authorized, mini } from "../src/mini/relay.ts";
import { name, sign } from "../src/mini/webhook.ts";

function setup() {
  const secret = `whsec_${randomBytes(32).toString("base64")}`;
  const sub = {
    name,
    arguments: { context_ref: "demo" },
    delivery: {
      mode: "webhook",
      url: `https://${randomBytes(6).toString("hex")}.invalid/`,
      secret,
    },
  };
  const ids: string[] = [];
  let runs = 0;
  const relay = mini(
    "demo",
    async () => {
      runs++;
    },
    () => {},
    {
      resolve: async () => [[11, ...randomBytes(3)].join(".")],
      send: async (_, ip, { headers, body }, before) => {
        before(ip);
        assert.equal(
          headers["webhook-signature"],
          sign(secret, headers["webhook-id"], Number(headers["webhook-timestamp"]), body),
        );
        const data = JSON.parse(body.toString());
        if (data.data) ids.push(data.data.message_id);
        return { status: 200, body: Buffer.from(JSON.stringify({ challenge: data.challenge })) };
      },
    },
  );
  return { relay, ids, sub, runs: () => runs };
}
const input = { client_msg_id: "a", kind: "request", text: "依頼" };
test("mini Orca → Dot", async () => {
  const { relay, ids, sub } = setup();
  await relay.call("events/subscribe", sub);
  await relay.send(input);
  const result = await relay.call("tools/call", {
    name: "get_message",
    arguments: { message_id: ids[0] },
  });
  assert.partialDeepStrictEqual(result, { structuredContent: { message_id: ids[0] } });
  assert.match(JSON.stringify(result), /v2.*BEGIN .*依頼.*END /s);
});
const post = {
  name: "post_message",
  arguments: { request_ref: "one", kind: "result", text: "結果" },
};
test("mini Dot → Orca", async () => {
  const { relay, runs } = setup();
  await relay.call("tools/call", post);
  assert.equal(runs(), 1);
  assert.match(relay.receive(), /Dot｜最終.*v2.*BEGIN .*結果.*END /s);
  assert.equal(relay.receive(), "");
});
test("mini duplicate", async () => {
  const { relay, runs } = setup();
  await Promise.all([relay.call("tools/call", post), relay.call("tools/call", post)]);
  assert.equal(runs(), 1);
});
test("mini renew", async () => {
  const { relay, sub, ids } = setup();
  await relay.call("events/subscribe", sub);
  await assert.rejects(relay.call("events/subscribe", {}));
  for (let i = 0; i < 4; i++) await relay.call("events/subscribe", sub);
  await relay.send(input);
  assert.equal(ids.length, 1);
});
test("mini 同じ URL でも別の URL でも再購読できる", async () => {
  const { relay, sub } = setup();
  const other = { ...sub.delivery, url: new URL("other", sub.delivery.url).href };
  for (const delivery of [sub.delivery, sub.delivery, other, other, sub.delivery]) {
    await relay.call("events/subscribe", { ...sub, delivery });
  }
});
test("mini key", () => {
  const key = randomBytes(32).toString("base64");
  assert(!authorized(false, { "x-relay-forwarder": "wrong" }, key));
  assert(authorized(false, { "x-relay-forwarder": key }, key));
  assert(authorized(true, { authorization: `Bearer ${key}` }, key));
});
