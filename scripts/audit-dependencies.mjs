#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SEVERITY_RANK = {
  info: 0,
  low: 1,
  moderate: 2,
  high: 3,
  critical: 4,
};

export const DEFAULT_ALLOWED_LICENSES = [
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "MPL-2.0",
  "Python-2.0",
  "BlueOak-1.0.0",
  "WTFPL",
  "Zlib",
];

export const DISALLOWED_LICENSE_PATTERNS = [/\bAGPL\b/i, /\bGPL\b/i, /\bSSPL\b/i];

export function isLicenseAllowed(licenseExpr, allowed = DEFAULT_ALLOWED_LICENSES) {
  if (!licenseExpr || typeof licenseExpr !== "string") {
    return false;
  }
  const normalized = licenseExpr.trim();
  if (!normalized || normalized.toUpperCase() === "UNLICENSED") {
    return false;
  }
  for (const pattern of DISALLOWED_LICENSE_PATTERNS) {
    if (pattern.test(normalized) && !/\bLGPL\b/i.test(normalized)) {
      return false;
    }
  }
  // Support SPDX compound expressions such as "(MIT OR Apache-2.0)" or "MIT AND ISC"
  const tokens = normalized
    .replace(/[()]/g, " ")
    .split(/\s+(?:OR|AND|WITH)\s+/i)
    .map((t) => t.trim())
    .filter(Boolean);

  if (normalized.includes(" OR ")) {
    return tokens.some((tok) => allowed.includes(tok));
  }
  return tokens.length > 0 && tokens.every((tok) => allowed.includes(tok));
}

export function evaluateVulnerabilities(auditReport, maxSeverity = "high", allowlist = []) {
  const threshold = SEVERITY_RANK[maxSeverity] ?? SEVERITY_RANK.high;
  const allowSet = new Set(allowlist);
  const violations = [];

  const vulnerabilities = auditReport?.vulnerabilities ?? {};
  for (const [pkg, info] of Object.entries(vulnerabilities)) {
    const sev = String(info?.severity ?? "info").toLowerCase();
    const rank = SEVERITY_RANK[sev] ?? 0;
    if (rank >= threshold && !allowSet.has(pkg)) {
      violations.push({
        package: pkg,
        severity: sev,
        fixAvailable: Boolean(info?.fixAvailable),
      });
    }
  }

  return {
    passed: violations.length === 0,
    threshold: maxSeverity,
    violations,
  };
}

export function collectPackageLicenses(targetDir) {
  const nodeModulesDir = path.join(targetDir, "node_modules");
  const results = [];
  if (!fs.existsSync(nodeModulesDir)) {
    return results;
  }

  function scanDir(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === ".bin") continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.name.startsWith("@")) {
        scanDir(fullPath);
        continue;
      }
      const pkgJsonPath = path.join(fullPath, "package.json");
      if (fs.existsSync(pkgJsonPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
          const rawLicense =
            typeof pkg.license === "string"
              ? pkg.license
              : pkg.license?.type ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(" OR ") : "");
          results.push({
            name: pkg.name ?? entry.name,
            version: pkg.version ?? "unknown",
            license: rawLicense,
          });
        } catch {
          // Ignore unreadable package manifests
        }
      }
    }
  }

  scanDir(nodeModulesDir);
  return results;
}

export function evaluateLicenses(packages, allowed = DEFAULT_ALLOWED_LICENSES, allowlist = []) {
  const allowSet = new Set(allowlist);
  const violations = [];

  for (const pkg of packages) {
    if (allowSet.has(pkg.name)) continue;
    if (!isLicenseAllowed(pkg.license, allowed)) {
      violations.push({
        name: pkg.name,
        version: pkg.version,
        license: pkg.license || "UNKNOWN",
      });
    }
  }

  return {
    passed: violations.length === 0,
    checkedCount: packages.length,
    violations,
  };
}

function runCli() {
  const args = process.argv.slice(2);
  let targetDir = process.cwd();
  let maxSeverity = "high";
  let skipLicense = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dir" && args[i + 1]) {
      targetDir = path.resolve(args[++i]);
    } else if (args[i] === "--max-severity" && args[i + 1]) {
      maxSeverity = args[++i];
    } else if (args[i] === "--skip-license") {
      skipLicense = true;
    }
  }

  let auditJson = {};
  try {
    const stdout = execSync("npm audit --omit=dev --json", {
      cwd: targetDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    auditJson = JSON.parse(stdout || "{}");
  } catch (err) {
    if (err.stdout) {
      auditJson = JSON.parse(String(err.stdout) || "{}");
    } else {
      throw err;
    }
  }

  const vulnResult = evaluateVulnerabilities(auditJson, maxSeverity);
  const licenseResult = skipLicense
    ? { passed: true, checkedCount: 0, violations: [] }
    : evaluateLicenses(collectPackageLicenses(targetDir));

  console.log(
    JSON.stringify(
      {
        targetDir,
        vulnerabilityAudit: vulnResult,
        licenseAudit: licenseResult,
      },
      null,
      2
    )
  );

  if (!vulnResult.passed || !licenseResult.passed) {
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli();
}
