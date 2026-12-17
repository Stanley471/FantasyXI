import type { NextFunction, Request, Response } from "express";
import type { Server } from "node:http";
import type { Socket } from "node:net";

export interface GracefulShutdownOptions {
  drainTimeoutMs?: number;
  healthPath?: string;
  onCleanup?: () => Promise<void> | void;
  onExit?: (code: number) => void;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

export class GracefulShutdownManager {
  private readonly drainTimeoutMs: number;
  private readonly healthPath: string;
  private readonly onCleanup?: () => Promise<void> | void;
  private readonly onExit?: (code: number) => void;
  private readonly logger: Pick<Console, "info" | "warn" | "error">;

  private server: Server | null = null;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private activeRequests = 0;
  private readonly sockets = new Map<Socket, { inFlight: number }>();
  private readonly drainWaiters: Array<() => void> = [];

  constructor(options: GracefulShutdownOptions = {}) {
    this.drainTimeoutMs = Math.max(100, options.drainTimeoutMs ?? 10_000);
    this.healthPath = options.healthPath ?? "/api/health";
    this.onCleanup = options.onCleanup;
    this.onExit = options.onExit;
    this.logger = options.logger ?? console;
  }

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  getActiveRequestCount(): number {
    return this.activeRequests;
  }

  attachServer(server: Server): void {
    this.server = server;
    server.on("connection", (socket: Socket) => {
      this.sockets.set(socket, { inFlight: 0 });
      socket.on("close", () => {
        this.sockets.delete(socket);
      });
    });
  }

  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (this.shuttingDown) {
        res.setHeader("Connection", "close");
        res.status(503).json({
          success: false,
          status: "shutting_down",
          message: "Server is shutting down",
        });
        return;
      }

      // Allow health check path to report 503 if shutdown begins mid-flight,
      // while still tracking the request to completion.
      void req.path;
      this.activeRequests += 1;
      const socket = req.socket as Socket | undefined;
      const socketState = socket ? this.sockets.get(socket) : undefined;
      if (socketState) {
        socketState.inFlight += 1;
      }

      let completed = false;
      const finalize = () => {
        if (completed) return;
        completed = true;
        this.activeRequests = Math.max(0, this.activeRequests - 1);

        if (socket && socketState) {
          socketState.inFlight = Math.max(0, socketState.inFlight - 1);
          if (this.shuttingDown && socketState.inFlight === 0 && !socket.destroyed) {
            socket.destroy();
          }
        }

        if (this.shuttingDown && this.activeRequests === 0) {
          while (this.drainWaiters.length > 0) {
            const resolve = this.drainWaiters.shift();
            resolve?.();
          }
        }
      };

      res.on("finish", finalize);
      res.on("close", finalize);
      next();
    };
  }

  private destroyIdleSockets(): void {
    for (const [socket, state] of this.sockets.entries()) {
      if (state.inFlight === 0 && !socket.destroyed) {
        socket.destroy();
      }
    }
  }

  private forceDestroyAllSockets(): void {
    for (const socket of this.sockets.keys()) {
      if (!socket.destroyed) {
        socket.destroy();
      }
    }
  }

  private waitForInFlightDrain(): Promise<boolean> {
    if (this.activeRequests === 0) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(false);
      }, this.drainTimeoutMs);
      timer.unref?.();

      this.drainWaiters.push(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private closeHttpServer(): Promise<void> {
    if (!this.server || !this.server.listening) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.server!.close((err) => {
        if (err) {
          this.logger.warn("[shutdown] Error closing HTTP server:", err);
        }
        resolve();
      });
    });
  }

  shutdown(signal: string): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.shuttingDown = true;
    this.logger.info(
      `[shutdown] Received ${signal}. Draining ${this.activeRequests} in-flight HTTP request(s) (timeout ${this.drainTimeoutMs}ms)...`
    );

    this.shutdownPromise = (async () => {
      let exitCode = 0;
      const serverClosePromise = this.closeHttpServer();
      this.destroyIdleSockets();

      const drainedCleanly = await this.waitForInFlightDrain();
      if (!drainedCleanly) {
        exitCode = 1;
        this.logger.warn(
          `[shutdown] Drain timeout (${this.drainTimeoutMs}ms) reached with ${this.activeRequests} request(s) still active; forcing socket close.`
        );
        this.forceDestroyAllSockets();
      }

      await serverClosePromise;

      if (this.onCleanup) {
        try {
          await this.onCleanup();
        } catch (err) {
          exitCode = 1;
          this.logger.error("[shutdown] Cleanup hook failed:", err);
        }
      }

      if (this.onExit) {
        this.onExit(exitCode);
      }
    })();

    return this.shutdownPromise;
  }
}
