import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { GracefulShutdownManager } from "../services/monitoring/gracefulShutdown.js";

describe("Express server graceful shutdown & request draining (issue #648)", () => {
  it("drains in-flight HTTP requests before closing and rejects new requests with 503", async () => {
    let cleanupCalled = 0;
    let exitCode: number | undefined;
    let releaseInFlight!: () => void;
    const inFlightStarted = new Promise<void>((resolve) => {
      const app = express();
      const manager = new GracefulShutdownManager({
        drainTimeoutMs: 2000,
        onCleanup: async () => {
          cleanupCalled += 1;
        },
        onExit: (code) => {
          exitCode = code;
        },
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      });

      app.use(manager.middleware());
      app.get("/slow", (_req, res) => {
        resolve();
        new Promise<void>((done) => {
          releaseInFlight = done;
        }).then(() => {
          res.status(200).json({ ok: true });
        });
      });

      const server = http.createServer(app);
      manager.attachServer(server);

      server.listen(0, "127.0.0.1", async () => {
        const addr = server.address() as { port: number };
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        // Start a slow in-flight request
        const slowPromise = fetch(`${baseUrl}/slow`);
        await inFlightStarted;
        assert.equal(manager.getActiveRequestCount(), 1);

        // Initiate graceful shutdown while /slow is in flight
        const shutdownPromise = manager.shutdown("SIGTERM");
        assert.equal(manager.isShuttingDown(), true);

        // New requests during shutdown must receive 503
        const rejectedRes = await fetch(`${baseUrl}/slow`).catch(() => null);
        if (rejectedRes) {
          assert.equal(rejectedRes.status, 503);
        }

        // Complete the in-flight request
        releaseInFlight();
        const slowRes = await slowPromise;
        assert.equal(slowRes.status, 200);
        assert.deepEqual(await slowRes.json(), { ok: true });

        await shutdownPromise;
        assert.equal(cleanupCalled, 1);
        assert.equal(exitCode, 0);
        assert.equal(manager.getActiveRequestCount(), 0);
      });
    });

    await inFlightStarted;
    // Wait a tick for shutdown assertions to complete
    await new Promise((r) => setTimeout(r, 100));
  });

  it("forces exit code 1 when drain timeout expires with stuck requests and is idempotent on duplicate signals", async () => {
    let cleanupCount = 0;
    let recordedExitCode: number | undefined;

    const app = express();
    const manager = new GracefulShutdownManager({
      drainTimeoutMs: 120,
      onCleanup: () => {
        cleanupCount += 1;
      },
      onExit: (code) => {
        recordedExitCode = code;
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });

    app.use(manager.middleware());
    let requestArrived!: () => void;
    const arrivedPromise = new Promise<void>((r) => {
      requestArrived = r;
    });
    app.get("/hang", () => {
      requestArrived();
      // Intentionally never respond to simulate a stuck request
    });

    const server = http.createServer(app);
    manager.attachServer(server);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const hangingFetch = fetch(`http://127.0.0.1:${addr.port}/hang`).catch(() => undefined);

    await arrivedPromise;
    const p1 = manager.shutdown("SIGTERM");
    const p2 = manager.shutdown("SIGINT");
    assert.equal(p1, p2, "duplicate signals must share the same shutdown promise");

    await p1;
    await hangingFetch;
    assert.equal(cleanupCount, 1);
    assert.equal(recordedExitCode, 1);
  });
});
