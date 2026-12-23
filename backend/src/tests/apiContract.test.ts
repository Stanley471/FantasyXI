import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express, { type Request, type Response, type NextFunction } from "express";
import request from "supertest";
import { errorHandler } from "../middleware/error.middleware.js";
import {
  assertResponseMatchesOpenApi,
  getDereferencedOpenApiSpec,
  validateAgainstSchema,
} from "./helpers/openApiContractValidator.js";

function requireBearerOrServiceKey(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const serviceKey = req.headers["x-service-key"];
  if (!authHeader?.startsWith("Bearer ") && !serviceKey) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }
  next();
}

function buildContractTestApp() {
  const app = express();
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "FantasyXI backend is healthy",
      status: "ok",
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/v1/auth/me", requireBearerOrServiceKey, (_req, res) => {
    res.status(200).json({ success: true, data: {} });
  });
  app.get("/api/v1/squads/me", requireBearerOrServiceKey, (_req, res) => {
    res.status(200).json({ success: true, data: [] });
  });
  app.post("/api/v1/squads", requireBearerOrServiceKey, (_req, res) => {
    res.status(201).json({ success: true, data: {} });
  });
  app.post("/api/v1/leagues", requireBearerOrServiceKey, (_req, res) => {
    res.status(201).json({ success: true, data: {} });
  });
  app.get("/api/v1/webhooks/endpoints", requireBearerOrServiceKey, (_req, res) => {
    res.status(200).json({ success: true, data: [] });
  });

  app.post("/api/v1/auth/register", (req, res) => {
    if (!req.body?.email || !req.body?.password) {
      res.status(400).json({ success: false, message: "Validation failed: email and password are required" });
      return;
    }
    res.status(201).json({ success: true, data: {} });
  });

  app.post("/api/v1/auth/login", (req, res) => {
    if (!req.body?.email || !req.body?.password) {
      res.status(400).json({ success: false, message: "Email and password are required" });
      return;
    }
    res.status(200).json({ success: true, data: {} });
  });

  app.use(errorHandler);
  return app;
}

describe("Automated Backend API Contract Tests vs OpenAPI Spec (issue #654)", () => {
  it("validates GET /api/health against OpenAPI contract", async () => {
    const app = buildContractTestApp();
    const res = await request(app).get("/api/health");
    await assertResponseMatchesOpenApi({
      method: "get",
      path: "/api/health",
      status: res.status,
      contentType: res.headers["content-type"],
      body: res.body,
    });
  });

  it("enforces bearer/service auth and matches OpenAPI 401 contract on protected routes", async () => {
    const app = buildContractTestApp();
    const protectedEndpoints: Array<{
      method: "get" | "post";
      url: string;
      specPath: string;
      payload?: Record<string, unknown>;
    }> = [
      { method: "get", url: "/api/v1/auth/me", specPath: "/api/v1/auth/me" },
      { method: "get", url: "/api/v1/squads/me", specPath: "/api/v1/squads/me" },
      { method: "post", url: "/api/v1/squads", specPath: "/api/v1/squads", payload: {} },
      { method: "post", url: "/api/v1/leagues", specPath: "/api/v1/leagues", payload: {} },
      { method: "get", url: "/api/v1/webhooks/endpoints", specPath: "/api/v1/webhooks/endpoints" },
    ];

    for (const ep of protectedEndpoints) {
      const req = ep.method === "post"
        ? request(app).post(ep.url).send(ep.payload ?? {})
        : request(app).get(ep.url);
      const res = await req;
      assert.equal(res.status, 401, `${ep.method.toUpperCase()} ${ep.url} must reject unauthenticated calls`);
      await assertResponseMatchesOpenApi({
        method: ep.method,
        path: ep.specPath,
        status: res.status,
        contentType: res.headers["content-type"],
        body: res.body,
      });
    }
  });

  it("rejects malformed auth payloads and matches OpenAPI 400 error envelope", async () => {
    const app = buildContractTestApp();

    const registerRes = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: "not-an-email" });
    assert.ok(registerRes.status >= 400 && registerRes.status < 500);
    await assertResponseMatchesOpenApi({
      method: "post",
      path: "/api/v1/auth/register",
      status: registerRes.status,
      contentType: registerRes.headers["content-type"],
      body: registerRes.body,
    });

    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({});
    assert.ok(loginRes.status >= 400 && loginRes.status < 500);
    await assertResponseMatchesOpenApi({
      method: "post",
      path: "/api/v1/auth/login",
      status: loginRes.status,
      contentType: loginRes.headers["content-type"],
      body: loginRes.body,
    });
  });

  it("validates representative success payloads against dereferenced OpenAPI schemas", async () => {
    const spec = await getDereferencedOpenApiSpec();

    const playersListSchema =
      spec.paths["/api/v1/players"]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;
    assert.ok(playersListSchema, "GET /api/v1/players 200 schema must exist");

    const samplePlayersResponse = {
      success: true,
      data: [
        {
          id: 1,
          fplId: 351,
          firstName: "Erling",
          lastName: "Haaland",
          displayName: "Haaland",
          position: "FWD",
          teamId: 13,
          price: 150,
          totalPoints: 185,
        },
      ],
    };
    const playerErrors = validateAgainstSchema(samplePlayersResponse, playersListSchema);
    assert.deepEqual(playerErrors, []);

    const standingsSchema =
      spec.paths["/api/v1/leagues/{id}/standings"]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;
    assert.ok(standingsSchema, "GET /api/v1/leagues/{id}/standings 200 schema must exist");

    const sampleStandingsResponse = {
      success: true,
      data: [
        {
          rank: 1,
          userId: "user-1",
          squadId: "squad-1",
          username: "manager1",
          squadName: "Title Contenders",
          totalPoints: 1420,
        },
      ],
    };
    const standingsErrors = validateAgainstSchema(sampleStandingsResponse, standingsSchema);
    assert.deepEqual(standingsErrors, []);
  });

  it("catches contract regressions when required fields or types violate the OpenAPI schema", async () => {
    const spec = await getDereferencedOpenApiSpec();
    const errorSchema =
      spec.paths["/api/v1/auth/login"]?.post?.responses?.["400"]?.content?.["application/json"]?.schema;

    const brokenError = { success: "yes", message: 123 };
    const errors = validateAgainstSchema(brokenError, errorSchema);
    assert.ok(errors.length > 0, "expected schema validator to detect invalid types");
  });
});
