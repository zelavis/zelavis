import assert from "node:assert/strict";
import test from "node:test";
import { machineProblems } from "../release-machine.mjs";

const GIB = 1024 ** 3;
const ready = { onBattery: false, availableMemory: 7 * GIB, freeDisk: 20 * GIB, dockerMemory: 7.6 * GIB };

test("a machine with power, memory, disk and Docker may qualify a release", () => {
  assert.deepEqual(machineProblems(ready), []);
  assert.deepEqual(machineProblems({ ...ready, availableMemory: undefined }), []);
});

test("each shortage is named, together", () => {
  const problems = machineProblems({ onBattery: true, availableMemory: 2 * GIB, freeDisk: GIB, dockerMemory: undefined });
  assert.equal(problems.length, 4);
  for (const [index, word] of ["battery", "2.0 GiB of memory", "1.0 GiB of disk", "Docker"].entries()) assert.match(problems[index], new RegExp(word));
  assert.match(machineProblems({ ...ready, dockerMemory: 2 * GIB })[0], /Docker has 2\.0 GiB/);
});
