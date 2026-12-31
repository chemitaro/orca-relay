import { appendFileSync, readFileSync, renameSync, statSync } from "node:fs";

export type Read = { readAt: number; tool: string; original?: string; count: number; ok: boolean };
const limit = 1_000_000;

// Kept apart from mini.jsonl, whose readers expect only messages and deliveries.
// Nothing here may throw: a lost record must not fail the answer to Dot.
export function readLog(file: string, warn: (message: string) => void = console.error) {
  const older = `${file}.1`;
  let latest = lastRead(file) ?? lastRead(older);
  const opened = new Set(
    [older, file]
      .flatMap(rows)
      .flatMap((row) => (row.tool === "get_message" && row.ok && row.original) || []),
  );
  function record(entry: Read) {
    latest = entry.readAt;
    try {
      const line = `${JSON.stringify(entry)}\n`;
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size + line.length > limit) renameSync(file, older);
      appendFileSync(file, line, { mode: 0o600 });
    } catch {
      warn("Dot read log failed");
    }
  }
  return { record, last: () => latest, opened };
}

function rows(file: string): Partial<Read>[] {
  let lines: string[];
  try {
    lines = readFileSync(file, "utf8").split("\n");
  } catch {
    return [];
  }
  return lines.filter(Boolean).flatMap((line) => {
    try {
      return JSON.parse(line) ?? [];
    } catch {
      return []; // Skip torn lines.
    }
  });
}

function lastRead(file: string) {
  return rows(file).findLast((row) => Number.isSafeInteger(row.readAt))?.readAt;
}
