import { NextFunction, Request, Response } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import {
  EscrowAccountRecoveryService,
  EscrowRecoveryError,
  escrowAccountRecoveryService,
  type InspectEscrowAccountParams,
  type RecoverEscrowAccountParams,
} from "../services/financial/escrowAccountRecoveryService.js";

interface RecoveryInput {
  sourceAccount: string;
  destinationAccount: string;
  expiresAt?: Date | string | number;
}

function validateInput(input: RecoveryInput): string | null {
  if (!StrKey.isValidEd25519PublicKey(input.sourceAccount)) {
    return "sourceAccount must be a valid Stellar public key";
  }
  if (!StrKey.isValidEd25519PublicKey(input.destinationAccount)) {
    return "destinationAccount must be a valid Stellar public key";
  }
  if (input.sourceAccount === input.destinationAccount) {
    return "sourceAccount and destinationAccount must be different accounts";
  }
  return null;
}

function parseExpiresAt(value: unknown): { valid: true; value?: Date | string | number } | { valid: false } {
  if (value === undefined || value === null || value === "") {
    return { valid: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? { valid: true, value } : { valid: false };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? { valid: true, value: trimmed } : { valid: false };
  }
  return { valid: false };
}

function parseRequestInput(req: Request, location: "query" | "body"): RecoveryInput | null {
  const source = location === "query" ? req.query : (req.body ?? {});
  const sourceAccount = source.sourceAccount;
  const destinationAccount = source.destinationAccount;
  const expiresAt = parseExpiresAt(source.expiresAt);
  if (
    typeof sourceAccount !== "string" ||
    typeof destinationAccount !== "string" ||
    !expiresAt.valid
  ) {
    return null;
  }
  return {
    sourceAccount: sourceAccount.trim(),
    destinationAccount: destinationAccount.trim(),
    expiresAt: expiresAt.value,
  };
}

function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof EscrowRecoveryError) {
    res.status(error.status).json({
      success: false,
      code: error.code,
      message: error.message,
      ...(error.blockers ? { blockers: error.blockers } : {}),
      ...(error.resultCodes ? { resultCodes: error.resultCodes } : {}),
    });
    return;
  }
  next(error);
}

export function createEscrowRecoveryController(
  service: EscrowAccountRecoveryService = escrowAccountRecoveryService
) {
  async function inspectEscrowRecovery(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user?.id) {
        res.status(401).json({ success: false, message: "Authentication required" });
        return;
      }
      const input = parseRequestInput(req, "query");
      if (!input) {
        res.status(400).json({
          success: false,
          message:
            "sourceAccount, destinationAccount and expiresAt must be valid request query parameters",
        });
        return;
      }
      const validationError = validateInput(input);
      if (validationError) {
        res.status(400).json({ success: false, message: validationError });
        return;
      }
      const params: InspectEscrowAccountParams = {
        sourceAccount: input.sourceAccount,
        destinationAccount: input.destinationAccount,
        expiresAt: input.expiresAt,
      };
      const plan = await service.inspect(params);
      res.status(200).json({ success: true, data: plan });
    } catch (error) {
      handleError(error, res, next);
    }
  }

  async function recoverEscrowAccount(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user?.id) {
        res.status(401).json({ success: false, message: "Authentication required" });
        return;
      }
      const input = parseRequestInput(req, "body");
      if (!input) {
        res.status(400).json({
          success: false,
          message:
            "sourceAccount, destinationAccount and expiresAt must be valid request body fields",
        });
        return;
      }
      const validationError = validateInput(input);
      if (validationError) {
        res.status(400).json({ success: false, message: validationError });
        return;
      }
      const params: RecoverEscrowAccountParams = {
        sourceAccount: input.sourceAccount,
        destinationAccount: input.destinationAccount,
        expiresAt: input.expiresAt,
      };
      const result = await service.recover(params);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      handleError(error, res, next);
    }
  }

  return { inspectEscrowRecovery, recoverEscrowAccount };
}

const controller = createEscrowRecoveryController();

export const inspectEscrowRecovery = controller.inspectEscrowRecovery;
export const recoverEscrowAccount = controller.recoverEscrowAccount;
