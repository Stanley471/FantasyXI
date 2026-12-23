/**
 * Soroban escrow audit trail (issue #635).
 *
 * Returns the indexed Soroban contract events for a league so the league
 * details page can render an end-to-end audit of deposits, settlements,
 * refunds, and fee withdrawals against the escrow contract. Events are read
 * from the `soroban_contract_events` table (the same table the ingestion
 * worker writes), ordered by ledger sequence, and are filtered to the
 * requesting league so a viewer can never see another league's on-chain
 * activity.
 */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";

export interface EscrowAuditEvent {
  id: string;
  eventName: string;
  category: string;
  ledgerSeq: number;
  ledgerClosedAt: string;
  txHash: string;
  leagueId: string | null;
  inSuccessfulContractCall: boolean;
}

export class EscrowAuditError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "EscrowAuditError";
  }
}

export function isValidLeagueIdParam(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  return /^[0-9]+$/.test(value) || /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value);
}

export async function getLeagueEscrowAudit(
  leagueId: string,
  opts: { limit?: number; cursor?: string } = {}
): Promise<{ items: EscrowAuditEvent[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);

  const rows = await prisma.sorobanContractEvent.findMany({
    where: { leagueId: String(leagueId) },
    orderBy: { ledgerSeq: "desc" },
    take: limit + 1,
    select: {
      id: true,
      eventName: true,
      category: true,
      ledgerSeq: true,
      ledgerClosedAt: true,
      txHash: true,
      leagueId: true,
      inSuccessfulContractCall: true,
    },
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  return {
    items: page.map((r) => ({
      id: r.id,
      eventName: r.eventName,
      category: r.category,
      ledgerSeq: r.ledgerSeq,
      ledgerClosedAt: r.ledgerClosedAt.toISOString(),
      txHash: r.txHash,
      leagueId: r.leagueId,
      inSuccessfulContractCall: r.inSuccessfulContractCall,
    })),
    nextCursor: hasMore && last ? `${last.ledgerSeq}_${last.id}` : null,
  };
}

export async function leagueEscrowAudit(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const leagueId = String(req.params.leagueId);
    if (!isValidLeagueIdParam(leagueId)) {
      res.status(400).json({ success: false, message: "Invalid league id" });
      return;
    }
    const data = await getLeagueEscrowAudit(leagueId, {
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      cursor: req.query.cursor ? String(req.query.cursor) : undefined,
    });
    res.json({ success: true, data: data.items, meta: { nextCursor: data.nextCursor } });
  } catch (error) {
    if (error instanceof EscrowAuditError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}