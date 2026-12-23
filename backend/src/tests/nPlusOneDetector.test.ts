import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import {
  NPlusOneDetector,
  isNPlusOneDetectorActive,
  normalizeSqlPattern,
  type NPlusOneFinding,
} from "../services/monitoring/nPlusOneDetector.js";
import { createNPlusOneMiddleware } from "../middleware/nPlusOneMiddleware.js";

describe("Database query N+1 detector (issue #647)", () => {
  it("normalizes SQL literals, parameters, and IN lists into canonical patterns", () => {
    const a = normalizeSqlPattern(`SELECT * FROM "Player" WHERE "id" = 42 AND "name" = 'Haaland'`);
    const b = normalizeSqlPattern(`SELECT * FROM "Player" WHERE "id" = 99 AND "name" = 'Salah'`);
    assert.equal(a, b);

    const inA = normalizeSqlPattern(`SELECT * FROM "Team" WHERE "id" IN ($1, $2, $3)`);
    const inB = normalizeSqlPattern(`SELECT * FROM "Team" WHERE "id" IN ($1)`);
    assert.equal(inA, inB);
  });

  it("activates in development and test environments and stays off in production by default", () => {
    assert.equal(isNPlusOneDetectorActive({ NODE_ENV: "development" }), true);
    assert.equal(isNPlusOneDetectorActive({ NODE_ENV: "test" }), true);
    assert.equal(isNPlusOneDetectorActive({ NODE_ENV: "production" }), false);
    assert.equal(
      isNPlusOneDetectorActive({ NODE_ENV: "production", N_PLUS_ONE_DETECTOR_ENABLED: "true" }),
      true
    );
    assert.equal(
      isNPlusOneDetectorActive({ NODE_ENV: "development", N_PLUS_ONE_DETECTOR_ENABLED: "false" }),
      false
    );
  });

  it("detects repeated query patterns within a scope once threshold is reached", () => {
    const findings: NPlusOneFinding[] = [];
    const detector = new NPlusOneDetector({
      enabled: true,
      threshold: 4,
      onDetect: (f) => findings.push(f),
    });

    detector.runInScope("GET /api/v1/leagues/1/standings", () => {
      for (let i = 1; i <= 6; i += 1) {
        detector.observe({
          query: `SELECT * FROM "Squad" WHERE "userId" = 'user-${i}'`,
          duration: 3,
        });
      }
      assert.equal(detector.getScopeFindings().length, 1);
    });

    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.count, 4);
    assert.equal(findings[0]!.scopeName, "GET /api/v1/leagues/1/standings");
  });

  it("throws in strict mode and ignores transaction control statements", () => {
    const detector = new NPlusOneDetector({
      enabled: true,
      threshold: 3,
      strict: true,
      onDetect: () => undefined,
    });

    detector.runInScope("tx-scope", () => {
      for (let i = 0; i < 5; i += 1) {
        assert.equal(detector.observe({ query: "BEGIN" }), null);
        assert.equal(detector.observe({ query: "COMMIT" }), null);
      }

      assert.throws(() => {
        for (let i = 0; i < 3; i += 1) {
          detector.observe({ query: `SELECT * FROM "User" WHERE id = ${i}` });
        }
      }, /N\+1 query pattern detected/);
    });
  });

  it("attaches X-NPlusOne-Detected header in Express middleware when N+1 occurs", async () => {
    const detector = new NPlusOneDetector({
      enabled: true,
      threshold: 3,
      onDetect: () => undefined,
    });

    const app = express();
    app.use(createNPlusOneMiddleware(detector));
    app.get("/items", (_req, res) => {
      for (let i = 0; i < 4; i += 1) {
        detector.observe({ query: `SELECT * FROM "Item" WHERE id = ${i}` });
      }
      res.json({ ok: true });
    });

    const res = await request(app).get("/items");
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-nplusone-detected"], "1");
  });
});
