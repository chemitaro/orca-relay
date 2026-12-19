import assert from "node:assert/strict";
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
        "--from",
        "orca-relay",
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
        "--from",
        "orca-relay",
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
        "--from",
        "orca-relay",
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
  for (const exit of [0, 1]) {
    writeFileSync(
      executable,
      `#!${process.execPath}
console.error("private diagnostic");
console.log(JSON.stringify({ok:false,error:{code:"no_active_sender_terminal",message:"private data"}}));
process.exitCode=${exit};
`,
    );
    await assert.rejects(send(chat, subject, body, "orchestration"), {
      message: "no_active_sender_terminal: Pass --from with your own terminal handle",
    });
  }
  writeFileSync(
    executable,
    `#!${process.execPath}
console.error("private diagnostic");
process.exitCode=2;
`,
  );
  await assert.rejects(send(chat, subject, body, "agent"), {
    message: "Orca CLI exited with code 2",
  });
} finally {
  rmSync(dir, { recursive: true });
}
