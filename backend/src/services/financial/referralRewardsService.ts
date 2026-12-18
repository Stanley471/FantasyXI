/**
 * Referral fee rebates paid in USDC on Stellar (#591).
 *
 * A referrer earns 1% of each entry fee their referee paid (20% of the 5%
 * platform fee) once the league has completed. Each membership is rewarded at
 * most once (unique member_id), and the transaction hash is stored before
 * submission so an unclear outcome is reconciled rather than paid again.
 */
import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../../config/db.js";
import { stellarService } from "./stellarService.js";

export const rebateCents = (entryFee: unknown): number => Math.floor(Math.round(Number(entryFee) * 100) / 100);

/** A submitted transaction not on the ledger after this long has expired */
const EXPIRY_MS = 10 * 60_000;

export interface DistributionReport {
  paid: number;
  failed: number;
  pending: number;
  skippedNoWallet: number;
}

export class ReferralRewardsService {
  constructor(private readonly db: any = prisma, private readonly stellar: any = stellarService) {}

  private async reconcile(): Promise<void> {
    const open = await this.db.referralPayout.findMany({ where: { status: "SUBMITTED" } });
    for (const hash of new Set<string>(open.map((p: any) => p.stellarTxHash))) {
      const found = await this.stellar.lookupPayment(hash);
      const since = open.find((p: any) => p.stellarTxHash === hash).updatedAt;
      const status =
        found === "SETTLED" ? "CONFIRMED" : found === "FAILED" || Date.now() - since.getTime() > EXPIRY_MS ? "FAILED" : null;
      if (status) await this.db.referralPayout.updateMany({ where: { stellarTxHash: hash }, data: { status } });
    }
    // Claimed but never signed (crash before submission): safe to release
    await this.db.referralPayout.updateMany({
      where: { status: "PENDING", updatedAt: { lt: new Date(Date.now() - EXPIRY_MS) } },
      data: { status: "FAILED" },
    });
  }

  public async distribute(secret = process.env.REFERRAL_REWARDS_SECRET): Promise<DistributionReport> {
    if (!secret) throw new Error("REFERRAL_REWARDS_SECRET is not configured");
    await this.reconcile();

    const memberships = await this.db.leagueMember.findMany({
      where: { hasPaid: true, league: { status: "COMPLETED" }, user: { referrerId: { not: null } } },
      include: { league: true, user: { include: { referrer: { include: { wallet: true } } } } },
    });
    const byReferrer = new Map<string, any[]>();
    for (const m of memberships) {
      if (rebateCents(m.league.entryFee) <= 0) continue;
      byReferrer.set(m.user.referrerId, [...(byReferrer.get(m.user.referrerId) ?? []), m]);
    }

    const report: DistributionReport = { paid: 0, failed: 0, pending: 0, skippedNoWallet: 0 };
    for (const [referrerId, owed] of byReferrer) {
      const wallet = owed[0].user.referrer.wallet?.stellarAddress;
      if (!wallet) {
        report.skippedNoWallet++;
        continue;
      }
      const batchId = crypto.randomUUID();
      const memberIds = owed.map((m) => m.id);
      await this.db.referralPayout.createMany({
        data: owed.map((m) => ({ referrerId, memberId: m.id, amount: rebateCents(m.league.entryFee) / 100, batchId })),
        skipDuplicates: true,
      });
      await this.db.referralPayout.updateMany({
        where: { memberId: { in: memberIds }, status: "FAILED" },
        data: { status: "PENDING", batchId, stellarTxHash: null },
      });
      const claimed = await this.db.referralPayout.findMany({ where: { batchId, status: "PENDING" } });
      if (claimed.length === 0) continue;

      const cents = claimed.reduce((sum: number, p: any) => sum + Math.round(Number(p.amount) * 100), 0);
      let outcome: string;
      try {
        const { xdr, hash } = await this.stellar.buildUsdcPayment(secret, wallet, (cents / 100).toFixed(2));
        await this.db.referralPayout.updateMany({ where: { batchId }, data: { status: "SUBMITTED", stellarTxHash: hash } });
        outcome = (await this.stellar.submitPathPayment(xdr)).status;
      } catch (error) {
        // Unsigned rows expire and signed ones are reconciled by hash on the next run
        console.error("[referrals] Payout failed:", error);
        report.pending++;
        continue;
      }
      if (outcome === "PENDING") {
        report.pending++;
        continue;
      }
      const status = outcome === "SETTLED" ? "CONFIRMED" : "FAILED";
      await this.db.referralPayout.updateMany({ where: { batchId }, data: { status } });
      report[status === "CONFIRMED" ? "paid" : "failed"]++;
    }
    return report;
  }

  public history(referrerId: string) {
    return this.db.referralPayout.findMany({
      where: { referrerId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, amount: true, status: true, stellarTxHash: true, createdAt: true },
    });
  }
}

export const referralRewardsService = new ReferralRewardsService();

/** GET /referral-payouts (own history) and POST /referral-rewards/distribute (admin) */
export async function referralRewards(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.method === "POST") {
      if (!process.env.REFERRAL_REWARDS_SECRET) {
        res.status(503).json({ success: false, message: "Referral payouts are not configured" });
        return;
      }
      res.json({ success: true, data: await referralRewardsService.distribute() });
      return;
    }
    res.json({ success: true, data: await referralRewardsService.history(req.user!.id) });
  } catch (error) {
    next(error);
  }
}
