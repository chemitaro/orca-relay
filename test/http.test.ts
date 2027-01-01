import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { Duplex } from "node:stream";
import test, { type TestContext } from "node:test";
import { relayServer } from "../src/mini/http.ts";
import { mini } from "../src/mini/relay.ts";

function setup(t: TestContext) {
  const dir = mkdtempSync("../.workbench/tests/http-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "mini-http.jsonl");
  const relay = mini(
    "private-context",
    async () => assert.fail(),
    () => {},
    {
      resolve: async () => assert.fail(),
      send: async () => assert.fail(),
    },
  );
  // Exercise Node's HTTP parser and response lifecycle without listening on a port.
  async function request(
    body: string,
    {
      local = false,
      key = "private-key",
      path = "/mcp",
      disconnect = false,
      abortResponse = false,
    } = {},
  ) {
    const server = relayServer(local, "private-key", relay, file);
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, done) {
        if (abortResponse) socket.destroy();
        else done();
      },
    });
    const received = once(server, "request");
    server.emit("connection", socket);
    socket.push(
      Buffer.from(
        [
          `POST ${path} HTTP/1.1`,
          "Host: private",
          "Connection: close",
          local ? `Authorization: Bearer ${key}` : `X-Relay-Forwarder: ${key}`,
          `Content-Length: ${Buffer.byteLength(body) + Number(disconnect)}`,
          "",
          body,
        ].join("\r\n"),
      ),
    );
    const [, res] = (await received) as [unknown, ServerResponse];
    if (disconnect) socket.destroy();
    if (!res.closed) await once(res, "close");
    return res.statusCode;
  }
  return { dir, file, request };
}

test("an HTTP request records only the known tool and transport metadata once", async (t) => {
  const { file, request } = setup(t);
  const before = Date.now();
  const status = await request(
    JSON.stringify({
      id: "private-id",
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "list_pending", arguments: { context_ref: "private-context" } },
    }),
  );
  assert.equal(status, 200);
  const { id, at, durationMs, ...rest } = JSON.parse(readFileSync(file, "utf8"));
  assert.match(id, /^[a-f0-9]{12}$/);
  assert(at >= before && at <= Date.now());
  assert(Number.isSafeInteger(durationMs) && durationMs >= 0);
  assert.deepEqual(rest, {
    local: false,
    authenticated: true,
    tool: "list_pending",
    status: 200,
    outcome: "finish",
  });
});

test("a disconnect during upload has no invented status or input in the log", async (t) => {
  const { file, request } = setup(t);
  await request("private-incomplete", { disconnect: true });
  const { id, at, durationMs, ...rest } = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(rest, {
    local: false,
    authenticated: true,
    tool: null,
    status: null,
    outcome: "close",
  });
});

test("a disconnect while sending a response is not a completed response", async (t) => {
  const { file, request } = setup(t);
  await request('{"jsonrpc":"2.0","method":"notifications/initialized"}', { abortResponse: true });
  const row = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(row.status, 202);
  assert.equal(row.outcome, "close");
});

test("rejected requests never copy credentials, URLs, RPC IDs or arbitrary tool names", async (t) => {
  const { file, request } = setup(t);
  const call = (name: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: "private-id",
      method: "tools/call",
      params: { name, arguments: { message_id: "private-input" } },
    });
  await request(call("get_message"), { key: "private-wrong" });
  await request(call("get_message"), { path: "/private?private" });
  await request(call("private-tool"));
  await request(call("constructor"));
  await request(call("get_message"));
  await request("private-invalid", { local: true, path: "/send" });
  const raw = readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /private|constructor|Bearer|[Ff]orwarder/);
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(new Set(rows.map((row) => row.id)).size, 6);
  assert.deepEqual(
    rows.map((r) => [r.local, r.authenticated, r.tool, r.status, r.outcome]),
    [
      [false, false, null, 401, "finish"],
      [false, true, null, 200, "finish"],
      [false, true, null, 200, "finish"],
      [false, true, null, 200, "finish"],
      [false, true, "get_message", 200, "finish"],
      [true, true, null, 400, "finish"],
    ],
  );
});

test("HTTP rows rotate before exceeding one MB and keep one older file", async (t) => {
  const { dir, file, request } = setup(t);
  writeFileSync(`${file}.1`, "oldest\n");
  writeFileSync(file, "\n".repeat(999_999));
  await request("private-bad-json");
  assert(statSync(file).size < 1_000_000);
  assert.equal(statSync(`${file}.1`).size, 999_999);
  assert.deepEqual(readdirSync(dir).sort(), ["mini-http.jsonl", "mini-http.jsonl.1"]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).tool, null);
});

test("an HTTP log write failure only emits a fixed warning", async (t) => {
  const { file, request } = setup(t);
  const warnings: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => warnings.push(args));
  mkdirSync(file);
  assert.equal(await request('{"jsonrpc":"2.0","method":"notifications/initialized"}'), 202);
  assert.deepEqual(warnings, [["HTTP log failed"]]);
});
