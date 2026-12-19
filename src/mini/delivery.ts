import { execFile } from "node:child_process";
import { promisify } from "node:util";

export function command(to: string, subject: string, text: string, notice = false) {
  return {
    args: [
      "orchestration",
      "send",
      "--from",
      "orca-relay",
      "--to",
      to,
      "--subject",
      subject,
      "--type",
      !notice && to.startsWith("term_") ? "question" : "handoff",
      "--body-file",
      "-",
      "--json",
    ],
    stdin: text,
  };
}

// execFile errors can include the command, message body and raw diagnostics.
// Only log text built from known failure categories.
class DeliveryError extends Error {}
export function deliveryErrorText(error: unknown) {
  return error instanceof DeliveryError ? error.message : "Orca delivery failed";
}
function response(output: string) {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}
function failure(stdout: string, stderr: string, code?: string | number, timedOut = false) {
  const error = response(stdout)?.error ?? response(stderr)?.error;
  if (error?.code === "no_active_sender_terminal")
    return new DeliveryError(
      "no_active_sender_terminal: Pass --from with your own terminal handle",
    );
  if (timedOut) return new DeliveryError("Orca CLI timed out");
  if (code === "ENOENT") return new DeliveryError("Orca CLI executable not found");
  if (code === "EACCES") return new DeliveryError("Orca CLI permission denied");
  if (typeof code === "number") return new DeliveryError(`Orca CLI exited with code ${code}`);
  return new DeliveryError(error ? "Orca CLI rejected delivery" : "Invalid Orca CLI response");
}

export function delivery(executable: string) {
  return async (to: string, subject: string, text: string, notice = false) => {
    const { args, stdin } = command(to, subject, text, notice);
    const run = promisify(execFile)(executable, args, {
      env: {},
      timeout: 10000,
      maxBuffer: 65536,
    });
    run.child.stdin?.on("error", () => {}).end(stdin);
    const { stdout, stderr } = await run.catch((error) => {
      throw failure(error.stdout, error.stderr, error.code, error.timedOut);
    });
    if (response(stdout)?.ok !== true) throw failure(stdout, stderr);
  };
}
