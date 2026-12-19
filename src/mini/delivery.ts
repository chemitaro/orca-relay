import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type DeliveryPath = "orchestration" | "agent";
export function paths(to: string): DeliveryPath[] {
  return to.startsWith("orca_session_id:") ? ["orchestration", "agent"] : ["orchestration"];
}
export function command(to: string, subject: string, text: string, path: DeliveryPath) {
  return path === "orchestration"
    ? {
        args: [
          "orchestration",
          "send",
          "--to",
          to,
          "--subject",
          subject,
          "--type",
          to.startsWith("term_") ? "question" : "handoff",
          "--body-file",
          "-",
          "--json",
        ],
        stdin: text,
      }
    : { args: ["agent", "send", to, text, "--json"], stdin: undefined };
}

export function delivery(executable: string) {
  return async (to: string, subject: string, text: string, path: DeliveryPath) => {
    const { args, stdin } = command(to, subject, text, path);
    const run = promisify(execFile)(executable, args, {
      env: {},
      timeout: 10000,
      maxBuffer: 65536,
    });
    run.child.stdin?.on("error", () => {}).end(stdin);
    const { stdout } = await run;
    if (JSON.parse(stdout).ok !== true) throw Error("delivery failed");
  };
}
