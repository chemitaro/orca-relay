import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";
import { authorized, mini } from "./relay.ts";
import { network } from "./webhook.ts";

process.umask(0o077);
const root = resolve(process.argv[2]),
  op = process.argv[3];
const file = (name: string) => join(root, name);
const read = (name: string) => readFileSync(file(name), "utf8");
const config = JSON.parse(read("trial.json"));
const host = [127, 0, 0, 1].join(".");
const bot = read("bot").trim();
if (!bot) throw Error("missing key");
if (op === "send" || op === "receive") {
  const response = await fetch(`http://${host}:${config.botPort}/${op}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bot}` },
    body: op === "send" ? await text(process.stdin) : "",
    redirect: "error",
  });
  if (!response.ok) throw Error("rejected");
  process.stdout.write(await response.text());
} else if (op === "serve") {
  const forwarder = read("forwarder").trim();
  if (!forwarder) throw Error("missing key");
  const log = file("mini.jsonl"),
    sub = "mini-subscription.json";
  const { automation } = JSON.parse(read("attach.json"));
  const relay = mini(
    config.context,
    async () => {
      const { stdout } = await promisify(execFile)(
        config.executable,
        ["automations", "run", automation, "--json"],
        { env: {}, timeout: 10000, maxBuffer: 65536 },
      );
      if (JSON.parse(stdout).ok !== true) throw Error();
    },
    (entry) => appendFileSync(log, `${JSON.stringify(entry)}\n`),
    network,
    existsSync(file(sub)) ? (JSON.parse(read(sub)) ?? undefined) : undefined,
    (s) => {
      writeFileSync(file(`${sub}.tmp`), JSON.stringify(s ?? null));
      renameSync(file(`${sub}.tmp`), file(sub));
    },
  );
  if (existsSync(log))
    for (const line of read("mini.jsonl").split("\n")) if (line) relay.record(JSON.parse(line));
  for (const local of [true, false]) {
    const server = createServer(async (req, res) => {
      let id = null;
      try {
        if (req.method !== "POST" || !authorized(local, req.headers, local ? bot : forwarder)) {
          res.writeHead(401).end();
          return;
        }
        if (local && req.url === "/receive") {
          res.end(relay.receive());
          return;
        }
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 131072) throw Error();
        }
        const data = JSON.parse(body);
        if (local) {
          if (req.url !== "/send") throw Error();
          res.end(JSON.stringify(await relay.send(data)));
          return;
        }
        if (req.url !== "/mcp" || data.jsonrpc !== "2.0") throw Error();
        if (data.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }
        id = data.id;
        if (typeof id !== "number" && typeof id !== "string") throw Error();
        if (data.params) delete data.params._meta;
        const result = await relay.call(data.method, data.params);
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      } catch {
        res
          .writeHead(local ? 400 : 200, { "Content-Type": "application/json" })
          .end(
            JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "rejected" } }),
          );
      }
    });
    server.listen(local ? config.botPort : config.dotPort, host);
    await once(server, "listening");
  }
  const child = spawn(
    JSON.parse(read("daemon.json")).client,
    ["run", "--log.format=json", "--config", file("client.json")],
    { cwd: root, env: {}, stdio: "ignore" },
  );
  child.once("exit", () => process.exit(1));
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      child.kill();
      process.exit(0);
    });
} else throw Error("expected directory and serve, send or receive");
