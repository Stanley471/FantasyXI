import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateLicenses,
  evaluateVulnerabilities,
  isLicenseAllowed,
} from "../../../scripts/audit-dependencies.mjs";

describe("Dependency vulnerability & license audit gate (issue #646)", () => {
  it("fails when vulnerabilities meet or exceed configured severity threshold", () => {
    const report = {
      vulnerabilities: {
        lodash: { severity: "moderate", fixAvailable: true },
        "bad-pkg": { severity: "critical", fixAvailable: false },
      },
    };

    const criticalGate = evaluateVulnerabilities(report, "critical");
    assert.equal(criticalGate.passed, false);
    assert.equal(criticalGate.violations.length, 1);
    assert.equal(criticalGate.violations[0].package, "bad-pkg");

    const allowlistedGate = evaluateVulnerabilities(report, "critical", ["bad-pkg"]);
    assert.equal(allowlistedGate.passed, true);
  });

  it("passes when all vulnerabilities are below threshold", () => {
    const report = {
      vulnerabilities: {
        debug: { severity: "low", fixAvailable: true },
      },
    };
    const res = evaluateVulnerabilities(report, "high");
    assert.equal(res.passed, true);
    assert.equal(res.violations.length, 0);
  });

  it("enforces license allowlist and blocks copyleft or unknown licenses", () => {
    assert.equal(isLicenseAllowed("MIT"), true);
    assert.equal(isLicenseAllowed("(MIT OR Apache-2.0)"), true);
    assert.equal(isLicenseAllowed("GPL-3.0"), false);
    assert.equal(isLicenseAllowed("AGPL-3.0-only"), false);
    assert.equal(isLicenseAllowed("UNLICENSED"), false);
    assert.equal(isLicenseAllowed(""), false);

    const evalRes = evaluateLicenses([
      { name: "express", version: "5.0.0", license: "MIT" },
      { name: "copyleft-lib", version: "1.0.0", license: "GPL-3.0" },
    ]);
    assert.equal(evalRes.passed, false);
    assert.equal(evalRes.violations.length, 1);
    assert.equal(evalRes.violations[0].name, "copyleft-lib");
  });
});
