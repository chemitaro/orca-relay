import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readLog } from "../src/mini/reads.ts";
import { type Entry, mini } from "../src/mini/relay.ts";

function setup(t: TestContext) {
  const dir = mkdtempSync("../.workbench/tests/reads-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "mini-reads.jsonl");
  const warnings: string[] = [];
  const log: Entry[] = [];
  const mails: string[] = [];
  function start() {
    const relay = mini(
      "private-context",
      async (_to, _subject, text) => void mails.push(text),
      (entry) => log.push(entry),
      { resolve: async () => [], send: async () => assert.fail() },
      undefined,
      undefined,
      undefined,
      readLog(file, (message) => warnings.push(message)),
    );
    for (const entry of [
      {
        key: "k",
        id: "root",
        original: "root",
        local: true,
        lines: ["Orca｜依頼｜", "", "", "private body"],
      },
      { id: "root", original: "root", webhookAt: Date.now(), answered: false },
      {
        key: "s",
        id: "extra",
        original: "root",
        local: true,
        lines: ["Orca｜補足｜", "", "", "private extra"],
      },
      { key: "d", id: "dot", original: "root", local: false, lines: ["", "Dot｜進み具合｜"] },
    ] satisfies Entry[])
      relay.record(entry);
    return relay;
  }
  return { file, dir, warnings, log, mails, start };
}
const call = (relay: ReturnType<typeof mini>, name: string, args: object) =>
  relay.call("tools/call", { name, arguments: args });
const rows = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

test("reads record time, tool, request, count and outcome without any text", async (t) => {
  const { file, log, start } = setup(t);
  const relay = start();
  const before = Date.now();
  await call(relay, "list_pending", { context_ref: "private-context" });
  await call(relay, "get_message", { message_id: "root" });
  await call(relay, "get_message", { message_id: "extra" });
  await call(relay, "get_receipts", { original: "root" });
  await assert.rejects(call(relay, "list_pending", { context_ref: "private-wrong" }));
  await assert.rejects(call(relay, "get_message", { message_id: "private-unknown" }));
  await assert.rejects(relay.call("tools/call", { name: "get_message" }));
  await assert.rejects(call(relay, "private-tool", {}));
  await relay.call("tools/list", {});
  const saved = rows(file);
  assert.deepEqual(
    saved.map(({ readAt, ...row }) => {
      assert(readAt >= before && readAt <= Date.now());
      return row;
    }),
    [
      { tool: "list_pending", count: 1, ok: true },
      { tool: "get_message", original: "root", count: 1, ok: true },
      { tool: "get_message", original: "root", count: 1, ok: true },
      { tool: "get_receipts", original: "root", count: 1, ok: true },
      { tool: "list_pending", count: 0, ok: false },
      { tool: "get_message", count: 0, ok: false },
      { tool: "get_message", count: 0, ok: false },
    ],
  );
  assert.doesNotMatch(readFileSync(file, "utf8"), /private/);
  assert.deepEqual(log, []);
});

test("a failed write still answers Dot", async (t) => {
  const { file, warnings, start } = setup(t);
  mkdirSync(file);
  const relay = start();
  assert.partialDeepStrictEqual(await call(relay, "get_message", { message_id: "root" }), {
    structuredContent: { message_id: "root" },
  });
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private|root|workbench/);
});

test("the stall notice adds one line with the last read, also after restart", async (t) => {
  const { file, mails, start } = setup(t);
  const stall = async () => {
    const relay = start();
    relay.record({ id: "late", original: "late", webhookAt: Date.now(), answered: false });
    await relay.checkStall(Date.now() + 300000);
    return mails.pop()?.split("\n").slice(1);
  };
  assert.deepEqual(await stall(), ["late", "Dotが最後に読みに来た時刻：記録なし"]);
  await call(start(), "get_message", { message_id: "root" });
  const at = new Date(rows(file)[0].readAt).toISOString();
  appendFileSync(file, '{"broken');
  assert.deepEqual(await stall(), ["late", `Dotが最後に読みに来た時刻：${at}`]);
});

test("the read log keeps one older generation and stays bounded", (t) => {
  const { file, dir } = setup(t);
  const entry = { readAt: 1, tool: "list_pending", count: 0, ok: true };
  writeFileSync(`${file}.1`, "oldest\n");
  writeFileSync(file, `${JSON.stringify(entry)}\n`.padStart(1_000_000, "\n"));
  assert.equal(readLog(file).last(), 1);
  readLog(file).record({ ...entry, readAt: 2 });
  assert.deepEqual(rows(file), [{ ...entry, readAt: 2 }]);
  assert.equal(statSync(`${file}.1`).size, 1_000_000);
  assert.deepEqual(readdirSync(dir).sort(), ["mini-reads.jsonl", "mini-reads.jsonl.1"]);
  rmSync(file);
  assert(!existsSync(file));
  assert.equal(readLog(file).last(), 1);
});
