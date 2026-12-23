import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import dotenv from "dotenv";
import apiV1Router from "./routes/index.js";
import devRoutes from "./routes/dev.routes.js";
import { apiRateLimiter, authorizationRateLimiter } from "./middleware/rateLimiter.js";
import { requestSigning } from "./middleware/requestSigning.js";
import { errorHandler } from "./middleware/error.middleware.js";
import { getJwks } from "./controllers/auth.controller.js";
import { requireAuth, requirePermission } from "./middleware/authMiddleware.js";
import { Permission } from "./config/permissions.js";
import { securityCanary } from "./middleware/securityCanary.js";

import { requestReadConsistency } from "./middleware/readConsistency.js";
import { nPlusOneMiddleware } from "./middleware/nPlusOneMiddleware.js";

// Multi-tenant middleware
import {
  tenantContext,
  tenantContextToHeaders,
  logTenantContext,
} from "./middleware/tenantContext.js";
import {
  enforceTenanBoundary,
  detectSchemaInjection,
  validateTenantConsistency,
} from "./middleware/tenantBoundary.js";

dotenv.config();

const app = express();

// Trust reverse proxies (Cloudflare, Nginx, ALB) for accurate client IP rate limiting
app.set("trust proxy", 1);

// Middleware
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const configured = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
      const cleanOrigin = origin.replace(/\/$/, "");
      if (
        cleanOrigin === configured ||
        cleanOrigin === "http://localhost:3000" ||
        cleanOrigin === "http://127.0.0.1:3000" ||
        cleanOrigin.endsWith(".vercel.app")
      ) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    // Lets the browser read the FPL degradation flag (issue #275)
    exposedHeaders: ["X-Data-Stale"],
  })
);
app.use(express.json());
app.use(securityCanary.guard);
// Decoys have no administrative effect. Probes create a shared, expiring lockout.
app.all(["/api/v1/admin/maintenance-shell", "/api/admin/maintenance-shell"], securityCanary.trigger);
app.all(["/api/v1/admin/canary/:token", "/api/admin/canary/:token"], securityCanary.trigger);
// Rate limiting runs before signature verification so unauthenticated
// clients cannot use the HMAC check as an unthrottled oracle.
// HMAC request signing for public read endpoints (issue #455). Pass-through
// while API_REQUEST_SIGNING_ENABLED is not "true"; when enabled it enforces
// X-Signature / X-Timestamp / X-Nonce on GETs to the public prefixes only
// (players, teams, gameweeks, fixtures, leaderboard, live, analytics,
// proof-of-reserve). Auth flows, mutations and private routes are untouched.
app.use(apiRateLimiter);
app.use(requestSigning);
app.use(requestReadConsistency);
app.use(nPlusOneMiddleware);

// ================================================================
// MULTI-TENANT MIDDLEWARE STACK
// ================================================================
// Order matters: tenant extraction → boundary validation → context headers

// 1. Extract tenant context (optional - routes can require it)
app.use(tenantContext({ required: false, debug: process.env.DEBUG_TENANT === "true" }));

// 2. Detect and block schema injection attempts
app.use(detectSchemaInjection);

// 3. Enforce tenant boundary (prevent cross-tenant access)
app.use(
  enforceTenanBoundary({
    debug: process.env.DEBUG_TENANT === "true",
    auditLog: true,
  })
);

// 4. Validate tenant consistency throughout request lifecycle
app.use(validateTenantConsistency);

// 5. Attach tenant context to response headers (for debugging/tracing)
app.use(tenantContextToHeaders);

// 6. Log tenant context in responses (optional)
if (process.env.DEBUG_TENANT === "true") {
  app.use(logTenantContext);
}

// ================================================================
// HEALTH CHECK ROUTES
// ================================================================

app.get("/", (_req: Request, res: Response) => {
  res.json({
    name: "FantasyXI API",
    version: "0.2.0",
    status: "running",
    multiTenant: true,
  });
});

app.get("/api/health", (req: Request, res: Response) => {
  const response: any = {
    success: true,
    message: "FantasyXI API is running",
    timestamp: new Date().toISOString(),
  };

  // Include tenant context if available
  if (req.tenant) {
    response.tenant = {
      id: req.tenant.id,
      tier: req.tenant.tier,
      schema: req.tenant.schemaName,
    };
  }

  res.json(response);
});

// ================================================================
// ADMIN ENDPOINTS FOR TENANT MANAGEMENT
// ================================================================

/**
 * GET /api/v1/admin/tenants - List all active tenants (admin only)
 * Requires authentication with ADMIN role
 */
app.get("/api/v1/admin/tenants", authorizationRateLimiter, requireAuth, requirePermission(Permission.SECURITY_REVIEW), async (_req: Request, res: Response) => {
  try {
    const { listActiveTenants } = await import(
      "./services/tenantContextService.js"
    );

    const tenants = await listActiveTenants();
    res.json({
      success: true,
      data: tenants,
      count: tenants.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to list tenants",
    });
  }
});

/**
 * GET /api/v1/admin/tenant-stats - Get tenant boundary violation statistics
 * Shows security audit data for the last 24 hours
 */
app.get("/api/v1/admin/tenant-stats", authorizationRateLimiter, requireAuth, requirePermission(Permission.SECURITY_REVIEW), async (_req: Request, res: Response) => {
  try {
    const { getTenantBoundaryStats } = await import(
      "./middleware/tenantBoundary.js"
    );

    const stats = await getTenantBoundaryStats();
    res.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to retrieve tenant statistics",
    });
  }
});

/**
 * POST /api/v1/admin/tenants - Create a new tenant (admin only)
 * Request body: { tier: 'ENTERPRISE' | 'SPONSORED', displayName: string }
 */
app.post("/api/v1/admin/tenants", authorizationRateLimiter, requireAuth, requirePermission(Permission.SECURITY_REVIEW), async (req: Request, res: Response) => {
  try {
    const { tier, displayName } = req.body;

    if (!tier || !displayName) {
      res.status(400).json({
        success: false,
        message: "Missing required fields: tier, displayName",
      });
      return;
    }

    const { createTenant } = await import(
      "./services/tenantContextService.js"
    );

    const tenant = await createTenant(tier, displayName);
    res.status(201).json({
      success: true,
      data: tenant,
      message: `Tenant created: ${tenant.displayName}`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : "Failed to create tenant",
    });
  }
});

// ================================================================
// API V1 ROUTES
// ================================================================
// All routes under /api/v1 inherit the tenant middleware stack

// Public JWK Set for access-token verification (issue #332)
app.get("/.well-known/jwks.json", getJwks);

// Interactive OpenAPI documentation (issue #510): Swagger UI at /api/docs
// and the raw spec at /api/docs/docs.json — development only, never in
// production. The router also 404s per-request when NODE_ENV is production.
if (isDocsEnabled()) {
  app.use("/api/docs", docsRouter);
}

// API v1 Routes
// Development-only helpers; every route returns 404 in production (issue #558)
app.use("/api/dev", devRoutes);
app.use("/api/v1", apiV1Router);
app.use("/api", apiV1Router);

// ================================================================
// GLOBAL ERROR HANDLER (MUST BE LAST)
// ================================================================

// Keep unknown routes machine-readable and consistent with controller 404s.
app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: {
      code: "NOT_FOUND",
      message: "Route not found",
      path: req.originalUrl || req.url,
    },
  });
});

app.use(errorHandler);

export default app;
