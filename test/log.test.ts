import assert from "node:assert/strict";
import test from "node:test";
import { restore } from "../src/mini/log.ts";

const entry = { failed: "発言" };
const prefix = Buffer.from(`${JSON.stringify(entry)}\r\n`);
test("skip a broken last line once at its byte offset without changing input", () => {
  for (const tail of ['{"broken":', '{"broken":\n']) {
    const data = Buffer.concat([prefix, Buffer.from(tail)]);
    const before = Buffer.from(data);
    const records: unknown[] = [],
      warnings: string[] = [];
    assert.equal(
      restore(
        data,
        (e) => records.push(e),
        (s) => warnings.push(s),
      ),
      tail.endsWith("\n") ? "" : "\n",
    );
    assert.deepEqual(records, [entry]);
    assert.deepEqual(warnings, [
      `mini.jsonl: skipped invalid final line at byte offset ${prefix.length}`,
    ]);
    assert.deepEqual(data, before);
  }
});
test("middle corruption is fatal and valid unterminated records are restored", () => {
  const data = Buffer.concat([prefix, Buffer.from("broken\n"), prefix]);
  assert.throws(
    () => restore(data, () => {}),
    new RegExp(`mini.jsonl: invalid JSON at byte offset ${prefix.length}$`),
  );
  const records: unknown[] = [];
  assert.equal(
    restore(Buffer.from(JSON.stringify(entry)), (e) => records.push(e)),
    "\n",
  );
  assert.deepEqual(records, [entry]);
  assert.throws(
    () =>
      restore(prefix, () => {
        throw Error("record failed");
      }),
    /record failed/,
  );
});
