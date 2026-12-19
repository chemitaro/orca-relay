import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import type { Entry } from "./relay.ts";

// Return the separator needed before the next append.
export function restore(
  file: string,
  record: (entry: Entry) => void,
  warn: (message: string) => void = console.error,
) {
  const data = readFileSync(file);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let offset = 0; offset < data.length; ) {
    const newline = data.indexOf(10, offset);
    const end = newline < 0 ? data.length : newline;
    const next = end + 1;
    if (end !== offset) {
      let entry: Entry;
      try {
        entry = JSON.parse(decoder.decode(data.subarray(offset, end)));
      } catch {
        if (next < data.length) throw Error(`mini.jsonl: invalid JSON at byte offset ${offset}`);
        writeFileSync(`${file}.truncated-${Date.now()}`, data.subarray(offset), {
          flag: "wx",
          mode: 0o600,
        });
        truncateSync(file, offset);
        warn(`mini.jsonl: backed up and truncated invalid final line at byte offset ${offset}`);
        return "";
      }
      record(entry);
    }
    offset = next;
  }
  return data.length && data.at(-1) !== 10 ? "\n" : "";
}
