import assert from "node:assert/strict";

for (const permission of ["net", "child", "worker"] as const)
  assert.equal(process.permission.has(permission), false);
process.env = {};
