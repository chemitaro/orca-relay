import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { restore } from "../src/mini/log.ts";

const entry = { failed: "発言" };
const prefix = Buffer.from(`${JSON.stringify(entry)}\r\n`);
function fixture(t: TestContext, data: Buffer) {
  const dir = mkdtempSync("../.workbench/tests/log-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "mini.jsonl");
  writeFileSync(file, data);
  return { file, dir };
}

test("back up exact trailing bytes before appending and restarting twice", (t) => {
  for (const tail of [Buffer.from('{"broken":\n'), Buffer.from([123, 34, 0xe3, 0x81])]) {
    const { file, dir } = fixture(t, Buffer.concat([prefix, tail]));
    const warnings: string[] = [];
    function restart() {
      const records: unknown[] = [];
      assert.equal(
        restore(
          file,
          (e) => records.push(e),
          (s) => warnings.push(s),
        ),
        "",
      );
      return records;
    }
    assert.deepEqual(restart(), [entry]);
    assert.deepEqual(readFileSync(file), prefix);
    const next = { failed: "次" };
    appendFileSync(file, `${JSON.stringify(next)}\n`);
    assert.deepEqual(restart(), [entry, next]);
    assert.deepEqual(restart(), [entry, next]);
    const backups = readdirSync(dir).filter((name) => name.startsWith("mini.jsonl.truncated-"));
    assert.equal(backups.length, 1);
    assert.deepEqual(readFileSync(join(dir, backups[0])), tail);
    assert.deepEqual(warnings, [
      `mini.jsonl: backed up and truncated invalid final line at byte offset ${prefix.length}`,
    ]);
  }
});

test("backup collision preserves the log and existing backup", (t) => {
  const data = Buffer.concat([prefix, Buffer.from("{")]);
  const { file } = fixture(t, data);
  t.mock.method(Date, "now", () => 123);
  const backup = `${file}.truncated-123`;
  writeFileSync(backup, "existing");
  assert.throws(() => restore(file, () => {}), { code: "EEXIST" });
  assert.deepEqual(readFileSync(file), data);
  assert.equal(readFileSync(backup, "utf8"), "existing");
});

test("middle corruption is fatal and valid unterminated records are restored", (t) => {
  const data = Buffer.concat([prefix, Buffer.from("broken\n"), prefix]);
  const { file, dir } = fixture(t, data);
  assert.throws(
    () => restore(file, () => {}),
    new RegExp(`mini.jsonl: invalid JSON at byte offset ${prefix.length}$`),
  );
  assert.deepEqual(readFileSync(file), data);
  assert.deepEqual(readdirSync(dir), ["mini.jsonl"]);
  const records: unknown[] = [];
  writeFileSync(file, JSON.stringify(entry));
  assert.equal(
    restore(file, (e) => records.push(e)),
    "\n",
  );
  assert.deepEqual(records, [entry]);
  assert.throws(
    () =>
      restore(file, () => {
        throw Error("record failed");
      }),
    /record failed/,
  );
});
