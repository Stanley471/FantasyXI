import { Request, Response, NextFunction } from "express";
import {
  sep24Service,
  Sep24Error,
  type Sep24TransactionKind,
} from "../services/financial/sep24Service.js";

function sendSep24Error(error: unknown, res: Response): boolean {
  if (error instanceof Sep24Error) {
    res.status(error.statusCode).json({
      success: false,
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    });
    return true;
  }
  return false;
}

export async function getSep24Info(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const forceRefresh = req.query.refresh === "true";
    const info = await sep24Service.getInfo(forceRefresh);
    res.json({ success: true, data: info });
  } catch (error) {
    if (sendSep24Error(error, res)) return;
    next(error);
  }
}

function createInteractiveHandler(kind: Sep24TransactionKind) {
  return async function handleInteractiveTransfer(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user?.id) {
        res.status(401).json({ success: false, message: "Authentication required." });
        return;
      }

      const body = req.body && typeof req.body === "object"
        ? (req.body as Record<string, unknown>)
        : {};
      if (typeof body.amount !== "string" && typeof body.amount !== "number") {
        res.status(400).json({ success: false, message: "amount is required." });
        return;
      }
      if (body.account !== undefined && typeof body.account !== "string") {
        res.status(400).json({ success: false, message: "account must be a string." });
        return;
      }
      if (body.lang !== undefined && typeof body.lang !== "string") {
        res.status(400).json({ success: false, message: "lang must be a string." });
        return;
      }

      const session = await sep24Service.createInteractiveSession({
        userId: req.user.id,
        kind,
        amount: body.amount,
        account: body.account,
        lang: body.lang,
      });
      res.status(201).json({ success: true, data: session });
    } catch (error) {
      if (sendSep24Error(error, res)) return;
      next(error);
    }
  };
}

export const createSep24Deposit = createInteractiveHandler("deposit");
export const createSep24Withdraw = createInteractiveHandler("withdraw");

export async function getSep24Transaction(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required." });
      return;
    }
    const session = await sep24Service.getSession(req.user.id, req.params.id as string);
    res.json({ success: true, data: session });
  } catch (error) {
    if (sendSep24Error(error, res)) return;
    next(error);
  }
}
