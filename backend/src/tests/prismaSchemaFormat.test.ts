import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(backendRoot, "..");
const prismaBin = path.join(
  backendRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "prisma.cmd" : "prisma"
);

describe("Prisma schema format CI check (#702)", () => {
  it("defines db:format:check in backend/package.json", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(backendRoot, "package.json"), "utf8")
    );
    assert.equal(pkg.scripts["db:format:check"], "prisma format --check");
  });

  it("enforces Prisma schema formatting in backend CI workflows", () => {
    const backendCi = fs.readFileSync(
      path.join(repoRoot, ".github", "workflows", "backend.yml"),
      "utf8"
    );
    const migrationCi = fs.readFileSync(
      path.join(repoRoot, ".github", "workflows", "migration-pipeline.yml"),
      "utf8"
    );

    assert.match(backendCi, /npm run db:format:check/);
    assert.match(migrationCi, /npm run db:format:check/);
  });

  it("passes prisma format --check on backend/prisma/schema.prisma", () => {
    const result = spawnSync(prismaBin, ["format", "--check"], {
      cwd: backendRoot,
      encoding: "utf8",
    });

    assert.equal(
      result.status,
      0,
      `Expected prisma format --check to pass:\n${result.stdout}\n${result.stderr}`
    );
  });

  it("fails prisma format --check on an unformatted Prisma schema", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prisma-fmt-check-"));
    try {
      const schemaPath = path.join(tempDir, "schema.prisma");
      fs.writeFileSync(
        schemaPath,
        'datasource db {\nprovider="postgresql"\n}\nmodel Example {\nid String @id\nname   String\n}\n'
      );

      const result = spawnSync(
        prismaBin,
        ["format", "--check", "--schema", schemaPath],
        {
          cwd: backendRoot,
          encoding: "utf8",
        }
      );

      assert.notEqual(
        result.status,
        0,
        "Unformatted schema should fail prisma format --check"
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
