import type { NextFunction, Request, Response } from "express";
import { nPlusOneDetector, type NPlusOneDetector } from "../services/monitoring/nPlusOneDetector.js";

export function createNPlusOneMiddleware(detector: NPlusOneDetector = nPlusOneDetector) {
  return function nPlusOneMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!detector.isEnabled()) {
      next();
      return;
    }

    const scopeName = `${req.method} ${req.path}`;
    detector.runInScope(scopeName, () => {
      const originalEnd = res.end.bind(res);
      res.end = ((...args: Parameters<Response["end"]>) => {
        const findings = detector.getScopeFindings();
        if (findings.length > 0 && !res.headersSent) {
          res.setHeader("X-NPlusOne-Detected", String(findings.length));
        }
        return originalEnd(...args);
      }) as Response["end"];

      next();
    });
  };
}

export const nPlusOneMiddleware = createNPlusOneMiddleware();
