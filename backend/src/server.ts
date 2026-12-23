import { eventFanout } from "./services/live/eventFanout.js";
import { attachLiveSocketServer, LIVE_SOCKET_PATH } from "./realtime/liveSocketServer.js";
import { initRedisChat } from "./services/chat/chatService.js";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import dotenv from "dotenv";
import app from "./app.js";
import { startJobQueue, stopJobQueue, getQueueHealth } from "./queues/jobQueue.js";
import { apiRateLimiter } from "./middleware/rateLimiter.js";
import { optionalAuth } from "./middleware/authMiddleware.js";
import { errorHandler } from "./middleware/error.middleware.js";
import { requireAuth, requirePermission } from "./middleware/authMiddleware.js";
import { Permission } from "./types/index.js";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express5";
import DataLoader from "dataloader";
import { prisma, getReadReplicaStatus, getSlowQueryCount } from "./config/db.js";
import { closeRedisClient, getRedisClient, warnIfRedisUnavailable } from "./config/redis.js";
import { preferReplicaReads } from "./middleware/readConsistency.js";
import { financialAuditLog } from "./services/audit/financialAuditLog.js";
import { resolvers } from "./graphql/resolvers.js";
import { typeDefs } from "./graphql/schema.js";
import { createComplexityPlugin } from "./graphql/complexityPlugin.js";
import { attachChatSocketServer } from "./realtime/chatSocketServer.js";
import { attachDraftSocketServer, DRAFT_SOCKET_PATH } from "./realtime/draftSocketServer.js";
import {
  attachNotificationSocketServer,
  NOTIFICATION_SOCKET_PATH,
} from "./realtime/notificationSocketServer.js";
import {
  transactionCoordinator,
  CoordinatedTransactionStatus,
} from "./services/financial/transactionCoordinatorService.js";
import { financialService } from "./services/financial/financialService.js";
import { jwtKeyRotationService } from "./services/auth/jwtKeyRotationService.js";
import { verifyAccessToken } from "./config/jwt.js";
import { fplClient } from "./services/fpl/fplClient.js";
import { partitionRotationWorker } from "./workers/partitionRotationWorker.js";
import {
  createSorobanEventIngestionService,
  type SorobanEventIngestionService,
} from "./services/financial/sorobanEventIngestionService.js";
import { metricsMiddleware } from "./middleware/metricsMiddleware.js";
import { exportMetrics, exportMetricsJson } from "./controllers/metrics.controller.js";
import {
  createStellarStreamService,
  type StellarStreamService,
} from "./services/financial/stellarStreamService.js";
import { createConnectionLeakDetector } from "./services/monitoring/connectionLeakDetector.js";
import { GracefulShutdownManager } from "./services/monitoring/gracefulShutdown.js";
import { startSessionStreamSubscriber, stopSessionStreamSubscriber } from "./services/auth/sessionStreamSync.js";
import { outboxRelayWorker } from "./services/outbox/outboxRelayWorker.js";
import { fplTrackingDaemon } from "./workers/fplTrackingDaemon.js";
import { injuryAlertService } from "./services/notifications/injuryAlertService.js";
import {
  createStellarLedgerTelemetryExporter,
  type StellarLedgerTelemetryExporter,
} from "./services/financial/stellarLedgerTelemetryExporter.js";
import { initializeOpenTelemetry } from "./telemetry/otel.js";

dotenv.config();

initializeOpenTelemetry();

const apolloServer = new ApolloServer({
  typeDefs,
  resolvers,
  plugins: [createComplexityPlugin(getRedisClient())],
});

// Trust reverse proxies (Cloudflare, Nginx, ALB) for accurate client IP rate limiting
app.set("trust proxy", 1);

// ============================================================
// Middleware
// ============================================================

const shutdownManager = new GracefulShutdownManager({
  drainTimeoutMs: Number(process.env.SHUTDOWN_DRAIN_TIMEOUT_MS || 10_000),
  onCleanup: async () => {
    partitionRotationWorker.stop();
    sorobanEventIngestion?.stop();
    stellarStream?.stop();
    outboxRelayWorker.stop();
    await stopJobQueue().catch(() => undefined);
    await Promise.allSettled([
      Promise.resolve(transactionCoordinator.stop()),
      Promise.resolve(jwtKeyRotationService.stop()),
      Promise.resolve(chatSocketServer?.close()),
      Promise.resolve(notificationSocketServer?.close()),
      Promise.resolve(financialAuditLog.close()),
      Promise.resolve(liveSocketServer?.close()),
      Promise.resolve(chatAdapter?.close()),
      Promise.resolve(eventFanout.close()),
      Promise.resolve(stopSessionStreamSubscriber()),
      Promise.resolve(closeRedisClient()),
      Promise.resolve(connectionLeakDetector?.stop()),
    ]);
  },
  onExit: (code) => process.exit(code),
});

// Metrics collection middleware (must be early to capture all requests)
app.use(shutdownManager.middleware());
app.use(metricsMiddleware);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, server-to-server)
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
  })
);
app.use(optionalAuth);
app.use(apiRateLimiter);
app.use(express.json());

// ============================================================
// Routes
// ============================================================

app.get("/", (_req: Request, res: Response) => {
  res.json({
    name: "FantasyXI API",
    version: "0.2.0",
    status: "running",
  });
});

app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "FantasyXI API is running",
    timestamp: new Date().toISOString(),
  });
});

// Queue internals are operational data: staff and SERVICE (e.g. monitoring) only
app.get(
  "/api/health/queues",
  requireAuth,
  requirePermission(Permission.SYSTEM_HEALTH_READ),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const health = await getQueueHealth();
      res.status(health.running ? 200 : 503).json({
        success: health.running,
        data: health,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  }
);

// Replica topology and lag are operational data, like queue health
app.get(
  "/api/health/database",
  requireAuth,
  requirePermission(Permission.SYSTEM_HEALTH_READ),
  (_req: Request, res: Response) => {
    res.json({
      success: true,
      data: { slowQueriesLastMinute: getSlowQueryCount() },
      timestamp: new Date().toISOString(),
    });
  },
);

app.get(
  "/api/health/replicas",
  requireAuth,
  requirePermission(Permission.SYSTEM_HEALTH_READ),
  (_req: Request, res: Response) => {
    const replicas = getReadReplicaStatus();
    res.json({
      success: true,
      data: {
        enabled: replicas.length > 0,
        appRegion: process.env.APP_REGION ?? null,
        replicas,
      },
      timestamp: new Date().toISOString(),
    });
  }
);

// FPL upstream circuit breaker and cache-tier metrics (issue #275), like queue health
app.get(
  "/api/health/fpl",
  requireAuth,
  requirePermission(Permission.SYSTEM_HEALTH_READ),
  (_req: Request, res: Response) => {
    res.json({
      success: true,
      data: { degraded: fplClient.isDegraded(), ...fplClient.getTelemetry() },
      timestamp: new Date().toISOString(),
    });
  }
);

// Real-time Stellar ledger close time and base fee snapshot (issue #631)
app.get(
  "/api/health/stellar/ledger",
  requireAuth,
  requirePermission(Permission.SYSTEM_HEALTH_READ),
  (_req: Request, res: Response) => {
    const snapshot = stellarLedgerTelemetry?.getSnapshot() ?? null;
    const healthy = snapshot?.healthy === true;
    res.status(healthy ? 200 : 503).json({
      success: healthy,
      data: snapshot,
      timestamp: new Date().toISOString(),
    });
  }
);

// ============================================================
// Metrics Endpoint (Prometheus)
// ============================================================

// Protected by service key authentication via requireAuth
app.get(
  "/metrics",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    await exportMetrics(req, res, next);
  }
);

// Metrics debug endpoint (JSON format)
app.get(
  "/metrics/json",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    await exportMetricsJson(req, res, next);
  }
);

// ============================================================
// Global error handler
// ============================================================

app.use(errorHandler);

// ============================================================
// Start server
// ============================================================

const PORT = process.env.PORT || 5000;
let chatSocketServer: ReturnType<typeof attachChatSocketServer> | null = null;
let notificationSocketServer: ReturnType<typeof attachNotificationSocketServer> | null = null;

/**
 * Transaction coordinator (issue #260): submitted hashes are tracked in the
 * database and polled until final. A deposit that lands after the wallet gave
 * up is pushed through the normal on-chain verification.
 */
function startTransactionCoordinator(): void {
  financialService.setTransactionTracker(transactionCoordinator);
  transactionCoordinator.onFinalized("DEPOSIT", async (change) => {
    if (change.status !== CoordinatedTransactionStatus.SUCCESS || !change.userId || !change.leagueId) return;
    await financialService.verifyAndConfirmPayment(change.userId, change.leagueId, change.txHash);
  });
  if (process.env.DATABASE_URL && process.env.TX_COORDINATOR_ENABLED !== "false") {
    transactionCoordinator.start();
  }
}

let liveSocketServer: ReturnType<typeof attachLiveSocketServer> | null = null;
let sorobanEventIngestion: SorobanEventIngestionService | null = null;
let stellarStream: StellarStreamService | null = null;
let chatAdapter: Awaited<ReturnType<typeof initRedisChat>> = null;
const connectionLeakDetector = createConnectionLeakDetector();
let stellarLedgerTelemetry: StellarLedgerTelemetryExporter | null = null;

async function startServer(): Promise<void> {
  connectionLeakDetector?.start();
  // Issue #731: warn (never fail) when the optional Redis connection is unavailable
  await warnIfRedisUnavailable();
  if (process.env.DATABASE_URL && process.env.PARTITION_ROTATION_ENABLED !== "false") {
    partitionRotationWorker.start();
  }
  // Soroban contract event ingestion (set SOROBAN_INGEST_ENABLED=false to disable)
  if (process.env.DATABASE_URL && process.env.SOROBAN_INGEST_ENABLED !== "false") {
    sorobanEventIngestion = await createSorobanEventIngestionService();
    sorobanEventIngestion?.start();
  }
  // Horizon SSE deposit listener (set STELLAR_STREAM_ENABLED=false to disable)
  if (process.env.DATABASE_URL && process.env.STELLAR_STREAM_ENABLED !== "false") {
    stellarStream = await createStellarStreamService();
    stellarStream?.start();
  }
  // Real-time ledger close time and base fee exporter (issue #631)
  if (
    process.env.NODE_ENV !== "test" &&
    process.env.STELLAR_LEDGER_TELEMETRY_ENABLED !== "false"
  ) {
    stellarLedgerTelemetry = createStellarLedgerTelemetryExporter();
    stellarLedgerTelemetry.start();
  }
  await eventFanout.start();
  if (process.env.DATABASE_URL && process.env.FPL_TRACKING_ENABLED !== "false") {
    injuryAlertService.start();
    fplTrackingDaemon.start();
  }
  chatAdapter = await initRedisChat();
  await apolloServer.start();
  app.use(
    "/graphql",
    // The schema is query-only, so GraphQL reads may be served by a replica
    preferReplicaReads,
    express.json(),
    expressMiddleware(apolloServer, {
      context: async ({ req }) => {
        // Optional viewer identity for name masking (issue #511): a valid
        // Bearer token lets the owner themselves and platform admins see
        // real names; missing or invalid tokens read as anonymous, exactly
        // like optionalAuth on the REST routes.
        let viewer: { id: string; role?: string | null } | undefined;
        const header = req.headers.authorization;
        if (header) {
          const parts = header.trim().split(/\s+/);
          if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
            try {
              const payload = verifyAccessToken(parts[1]);
              if (payload.userId) {
                viewer = { id: payload.userId, role: payload.role ?? null };
              }
            } catch {
              // Ignore invalid tokens for optional authentication.
            }
          }
        }
        return {
          viewer,
          loaders: {
            users: new DataLoader(async (ids) => {
            const records = await prisma.user.findMany({
              where: { id: { in: [...ids].map(String) } },
              include: { wallet: true, squads: true, createdLeagues: true },
            });
            const byId = new Map(records.map((record) => [record.id, record]));
            return ids.map((id) => byId.get(String(id)) ?? null);
          }),
          players: new DataLoader(async (ids) => {
            const records = await prisma.player.findMany({
              where: { id: { in: [...ids].map(Number) } },
              include: { team: true },
            });
            const byId = new Map(records.map((record) => [record.id, record]));
            return ids.map((id) => byId.get(Number(id)) ?? null);
          }),
          },
        };
      },
    }),
  );

  const httpServer = app.listen(PORT, () => {
  console.log(`
  ⚽ FantasyXI API Server
  ────────────────────────
  Port:     ${PORT}
  Env:      ${process.env.NODE_ENV || "development"}
  URL:      http://localhost:${PORT}
  Health:   http://localhost:${PORT}/api/health
  `);

  // Background jobs (set JOB_QUEUE_ENABLED=false to run the API without workers)
  if (process.env.DATABASE_URL && process.env.JOB_QUEUE_ENABLED !== "false") {
    startJobQueue(process.env.DATABASE_URL).catch((error) =>
      console.error("[jobs] Failed to start job queue:", error)
    );
  }
  });

  // Real-time league chat and user notifications share the HTTP server's port
  shutdownManager.attachServer(httpServer);
  chatSocketServer = attachChatSocketServer(httpServer, { passthroughPaths: [NOTIFICATION_SOCKET_PATH, LIVE_SOCKET_PATH, DRAFT_SOCKET_PATH] });
  attachDraftSocketServer(httpServer);
  notificationSocketServer = attachNotificationSocketServer(httpServer);
  liveSocketServer = attachLiveSocketServer(httpServer);
  startTransactionCoordinator();

  // Issue #439: start cross-node session revocation stream subscriber
  startSessionStreamSubscriber();

  // Issue #438: start transactional outbox relay worker
  if (process.env.DATABASE_URL && process.env.OUTBOX_RELAY_ENABLED !== "false") {
    outboxRelayWorker.start();
  }

  // Initialize JWT signing key rotation and preload keys
  await jwtKeyRotationService.start().catch((err) => {
    console.warn("[jwt-keys] Failed to initialize key rotation service:", err);
  });
}

startServer().catch((error) => {
  console.error("Failed to start FantasyXI API:", error);
  if (error && error.stack) console.error(error.stack);
  process.exitCode = 1;
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void shutdownManager.shutdown(signal);
  });
}
