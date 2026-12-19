import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(here, "gameweek-deadline.js");

test("load script declares scenarios, thresholds and checks", () => {
  assert.ok(existsSync(scriptPath), "gameweek-deadline.js exists");
  const source = readFileSync(scriptPath, "utf8");
  assert.match(source, /export const options/, "declares k6 options");
  assert.match(source, /scenarios\s*:/, "declares load scenarios");
  assert.match(source, /thresholds\s*:/, "declares thresholds");
  assert.match(source, /export default function/, "declares the default VU function");
  assert.match(source, /check\(/, "uses checks");
  for (const endpoint of ["standings", "activity", "/value", "league-detail"]) {
    assert.ok(source.includes(endpoint), `references ${endpoint}`);
  }
});

test("load script validates with k6 inspect when k6 is installed", () => {
  const k6 = spawnSync("k6", ["inspect", scriptPath], { encoding: "utf8" });
  if (k6.error?.code === "ENOENT") {
    // k6 is a binary, not an npm dependency; skip the structural validation
    // when it is not installed in the current environment.
    return;
  }
  assert.equal(k6.status, 0, `k6 inspect failed: ${k6.stderr}`);
  const inspected = JSON.parse(k6.stdout);
  assert.ok(inspected.scenarios && Object.keys(inspected.scenarios).length > 0, "inspected scenarios present");
  assert.ok(inspected.thresholds && Object.keys(inspected.thresholds).length > 0, "inspected thresholds present");
});