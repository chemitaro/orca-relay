// Standalone integration check. Only the generated fake CLI is started.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { delivery } from "../src/mini/delivery.ts";

const dir = mkdtempSync(resolve(".workbench/tests/cli-"));
try {
  const executable = join(dir, "orca.cjs");
  const chat = `orca_session_id:${randomUUID()}`;
  const body = 'Dot｜最終\n`echo` "quoted"\n本文';
  const subject = "Dot｜最終 demo";
  const send = delivery(executable);
  for (const [to, args, input, path] of [
    [
      chat,
      [
        "orchestration",
        "send",
        "--to",
        chat,
        "--subject",
        subject,
        "--type",
        "handoff",
        "--body-file",
        "-",
        "--json",
      ],
      body,
      "orchestration",
    ],
    [
      "bot:Demo Bot",
      [
        "orchestration",
        "send",
        "--to",
        "bot:Demo Bot",
        "--subject",
        subject,
        "--type",
        "handoff",
        "--body-file",
        "-",
        "--json",
      ],
      body,
      "orchestration",
    ],
    [chat, ["agent", "send", chat, body, "--json"], "", "agent"],
    [
      "term_demo",
      [
        "orchestration",
        "send",
        "--to",
        "term_demo",
        "--subject",
        subject,
        "--type",
        "question",
        "--body-file",
        "-",
        "--json",
      ],
      body,
      "orchestration",
    ],
  ] as const) {
    writeFileSync(
      executable,
      `#!${process.execPath}
const assert=require("node:assert/strict");
assert.deepEqual(process.argv.slice(2),${JSON.stringify(args)});
assert.equal(require("node:fs").readFileSync(0,"utf8"),${JSON.stringify(input)});
console.log(JSON.stringify({ok:true}));
`,
      { mode: 0o700 },
    );
    await send(to, subject, body, path);
  }
} finally {
  rmSync(dir, { recursive: true });
}
