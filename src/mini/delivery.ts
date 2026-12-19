import { execFile } from "node:child_process";
import { promisify } from "node:util";

export function command(to: string, subject: string, text: string) {
  return to.startsWith("term_")
    ? {
        args: [
          "orchestration",
          "send",
          "--to",
          to,
          "--subject",
          subject,
          "--type",
          "question",
          "--body-file",
          "-",
          "--json",
        ],
        stdin: text,
      }
    : { args: ["agent", "send", to, text, "--json"], stdin: undefined };
}

export function delivery(executable: string) {
  return async (to: string, subject: string, text: string) => {
    const { args, stdin } = command(to, subject, text);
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
