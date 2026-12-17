/** Commissioner view of a league's disputes and escrow funding (#590). Creator only. */
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";
import { disputeService } from "../financial/disputeService.js";

export class EscrowViewError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "EscrowViewError";
  }
}

export function summariseEscrow(
  league: { status: string; entryFee: unknown },
  paidMembers: number,
  confirmedCents: number,
  openDisputes: number
) {
  const expectedCents = Math.round(Number(league.entryFee) * 100) * paidMembers;
  return {
    leagueStatus: league.status,
    paidMembers,
    expected: expectedCents / 100,
    confirmed: confirmedCents / 100,
    shortfall: Math.max(0, expectedCents - confirmedCents) / 100,
    openDisputes,
    // An open dispute freezes settlement until an administrator resolves it
    settlementBlocked: openDisputes > 0,
  };
}

async function requireCreator(leagueId: string, userId: string) {
  const league = await prisma.league.findUnique({ where: { id: leagueId } });
  if (!league) throw new EscrowViewError("League not found", 404);
  if (league.creatorId !== userId) throw new EscrowViewError("Only the commissioner can do that", 403);
  return league;
}

/** Disputes hold BigInts and wallet addresses; expose only what a commissioner needs */
const present = (d: any) => ({
  id: d.id,
  status: d.status,
  reason: d.reason,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
  resolutionNotes: d.resolutionNotes ?? null,
  frozen: Boolean(d.freezeTxHash),
  evidence: d.evidence.map((e: any) => ({ id: e.id, submittedAt: e.submittedAt, description: e.description, evidenceUrl: e.evidenceUrl ?? null })),
});

export async function getDisputeReview(leagueId: string, userId: string) {
  const league = await requireCreator(leagueId, userId);
  const [disputes, paidMembers, deposits] = await Promise.all([
    disputeService.getDisputesForLeague(leagueId),
    prisma.leagueMember.count({ where: { leagueId, status: "ACTIVE", hasPaid: true } }),
    prisma.transaction.aggregate({
      where: { leagueId, type: "ENTRY_FEE", status: "CONFIRMED" },
      _sum: { amount: true },
    }),
  ]);
  const open = disputes.filter((d) => d.status === "OPEN" || d.status === "UNDER_REVIEW").length;
  return {
    escrow: summariseEscrow(league, paidMembers, Math.round(Number(deposits._sum.amount ?? 0) * 100), open),
    disputes: disputes.map(present),
  };
}

export async function addCommissionerNote(leagueId: string, userId: string, disputeId: string, body: any) {
  await requireCreator(leagueId, userId);
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  if (description.length < 3 || description.length > 1000) throw new EscrowViewError("Note must be 3-1000 characters");
  const url = body?.evidenceUrl;
  if (url !== undefined && (typeof url !== "string" || !/^https:\/\/\S{1,500}$/.test(url))) {
    throw new EscrowViewError("Evidence link must be an https URL");
  }
  const dispute = await disputeService.getDispute(disputeId);
  if (!dispute || dispute.leagueId !== leagueId) throw new EscrowViewError("Dispute not found", 404);
  if (dispute.status !== "OPEN" && dispute.status !== "UNDER_REVIEW") throw new EscrowViewError("This dispute is closed", 409);
  return present(await disputeService.addEvidence(disputeId, { submittedBy: userId, description, evidenceUrl: url }));
}

export async function disputeReview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const leagueId = String(req.params.leagueId);
    const data =
      req.method === "POST"
        ? await addCommissionerNote(leagueId, req.user!.id, String(req.params.disputeId), req.body)
        : await getDisputeReview(leagueId, req.user!.id);
    res.json({ success: true, data });
  } catch (error) {
    if (error instanceof EscrowViewError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
