import type { Entry } from "./relay.ts";

// Return the separator needed before the next append. Restoration never writes.
export function restore(
  data: Buffer,
  record: (entry: Entry) => void,
  warn: (message: string) => void = console.error,
) {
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
        warn(`mini.jsonl: skipped invalid final line at byte offset ${offset}`);
        break;
      }
      record(entry);
    }
    offset = next;
  }
  return data.length && data.at(-1) !== 10 ? "\n" : "";
}
