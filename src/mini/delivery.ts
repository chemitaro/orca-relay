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
const rejections = new Set([
  "session_caller_not_live",
  "session_caller_unknown",
  "session_caller_host_boundary",
  "session_caller_provider_id",
  "terminal_not_found",
  "terminal_exited",
  "dispatch_inactive",
  "no_active_sender_terminal",
]);
class DeliveryError extends Error {
  kind: string;
  rejected: boolean;
  constructor(message: string, code?: unknown, noEffects = false) {
    super(message);
    this.kind =
      typeof code === "string" && (rejections.has(code) || code === "runtime_timeout")
        ? code
        : "unknown";
    this.rejected = noEffects || rejections.has(this.kind);
  }
}
export function failureKind(error: unknown) {
  return error instanceof DeliveryError ? error.kind : "unknown";
}
export function redirect(error: unknown, to: string, next: string | undefined, text: string) {
  if (
    !(error instanceof DeliveryError && error.rejected) ||
    !next?.startsWith("orca_session_id:") ||
    next === to
  )
    return;
  return {
    to: next,
    text: text.replace("\nBEGIN ", "\n元の宛先は終了。最後に送った会話へ転送\nBEGIN "),
  };
}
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
function failure(stdout: string, stderr: string, code?: string | number) {
  const error = response(stdout)?.error ?? response(stderr)?.error;
  if (error?.code === "no_active_sender_terminal")
    return new DeliveryError(
      "no_active_sender_terminal: Pass --from with your own terminal handle",
      error.code,
    );
  if (code === "ENOENT") return new DeliveryError("Orca CLI executable not found");
  if (code === "EACCES") return new DeliveryError("Orca CLI permission denied");
  if (typeof code === "number")
    return new DeliveryError(
      `Orca CLI exited with code ${code}`,
      error?.code,
      error?.data?.effectsApplied === false,
    );
  return new DeliveryError(
    error ? "Orca CLI rejected delivery" : "Invalid Orca CLI response",
    error?.code,
    error?.data?.effectsApplied === false,
  );
}

async function execute(executable: string, args: string[], stdin: string, timeout: number) {
  const run = promisify(execFile)(executable, args, { env: {}, timeout, maxBuffer: 65536 });
  run.child.stdin?.on("error", () => {}).end(stdin);
  const { stdout, stderr } = await run;
  return { stdout, stderr };
}
export function delivery(executable: string, run = execute) {
  return async (to: string, subject: string, text: string, notice = false) => {
    const { args, stdin } = command(to, subject, text, notice);
    async function attempt(retry?: string): Promise<void> {
      let stdout = "",
        stderr = "",
        code: string | number | undefined,
        timedOut = false,
        failed = false;
      try {
        ({ stdout, stderr } = await run(
          executable,
          retry ? [...args, "--retry-request", retry] : args,
          stdin,
          60000,
        ));
      } catch (cause) {
        failed = true;
        const err = cause as {
          stdout?: string;
          stderr?: string;
          code?: string | number;
          killed?: boolean;
          signal?: string;
          timedOut?: boolean;
        };
        stdout = err.stdout ?? "";
        stderr = err.stderr ?? "";
        code = err.code;
        timedOut = !!err.timedOut || !!(err.killed && err.signal === "SIGTERM");
      }
      const result = response(stdout);
      if (!failed && result?.ok === true) return;
      const error = result?.error ?? response(stderr)?.error;
      if (timedOut || error?.code === "runtime_timeout") {
        const id = error?.data?.orchestrationRequestId;
        // Replay only an identity issued by Orca. A killed CLI may have printed nothing.
        if (
          !retry &&
          typeof id === "string" &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
        )
          return attempt(id);
        throw new DeliveryError(
          "Orca CLI timed out",
          error?.code === "runtime_timeout" ? "runtime_timeout" : undefined,
        );
      }
      if (retry) throw new DeliveryError("Orca CLI timed out");
      throw failure(stdout, stderr, code);
    }
    return attempt();
  };
}
