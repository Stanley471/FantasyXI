import { describe, it } from "node:test";
import assert from "node:assert";
import { ActivityError, getLeagueActivity, parseCursor } from "../services/league/activityFeedService.js";
import { rebateCents, ReferralRewardsService } from "../services/financial/referralRewardsService.js";

function fakeDb() {
  const rows: any[] = [];
  const matches = (r: any, where: any) =>
    Object.entries(where).every(([k, v]: [string, any]) =>
      v?.in ? v.in.includes(r[k]) : v?.lt ? r[k] < v.lt : r[k] === v
    );
  return {
    rows,
    leagueMember: {
      findMany: async () => [
        { id: "m1", league: { entryFee: 25 }, user: { referrerId: "r", referrer: { wallet: { stellarAddress: "G" } } } },
      ],
    },
    referralPayout: {
      findMany: async ({ where }: any) => rows.filter((r) => matches(r, where)),
      createMany: async ({ data }: any) => {
        for (const d of data) {
          if (!rows.some((r) => r.memberId === d.memberId)) rows.push({ status: "PENDING", updatedAt: new Date(), ...d });
        }
      },
      updateMany: async ({ where, data }: any) =>
        rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, data)),
    },
  };
}

const stellar = (outcome: string) => {
  const sent: string[] = [];
  return {
    sent,
    buildUsdcPayment: async (_s: string, _d: string, amount: string) => ({ xdr: amount, hash: "h" }),
    submitPathPayment: async (xdr: string) => (sent.push(xdr), { status: outcome }),
    lookupPayment: async () => "SETTLED",
  };
};

describe("referral rewards", () => {
  it("pays 1% of the entry fee exactly once", async () => {
    const db = fakeDb();
    const chain = stellar("SETTLED");
    const service = new ReferralRewardsService(db, chain);
    assert.equal((await service.distribute("s")).paid, 1);
    await service.distribute("s");
    assert.deepEqual(chain.sent, ["0.25"]);
  });

  it("never resends an unclear payment, and retries a rejected one", async () => {
    const unclear = stellar("PENDING");
    const first = new ReferralRewardsService(fakeDb(), unclear);
    await first.distribute("s");
    await first.distribute("s");
    assert.equal(unclear.sent.length, 1);

    const rejected = stellar("ABORTED");
    const second = new ReferralRewardsService(fakeDb(), rejected);
    await second.distribute("s");
    await second.distribute("s");
    assert.equal(rejected.sent.length, 2);
  });

  it("rounds down and needs a funding key", async () => {
    assert.equal(rebateCents(0.99), 0);
    await assert.rejects(new ReferralRewardsService(fakeDb(), stellar("SETTLED")).distribute(""), /REFERRAL_REWARDS_SECRET/);
  });
});

describe("activity feed input", () => {
  it("rejects bad filters, limits and cursors before querying", async () => {
    await assert.rejects(getLeagueActivity("l", { id: "u" } as any, { type: "nope" }), ActivityError);
    await assert.rejects(getLeagueActivity("l", { id: "u" } as any, { limit: "0" }), ActivityError);
    assert.throws(() => parseCursor("garbage"), ActivityError);
    assert.equal(parseCursor("2026-01-01T00:00:00.000Z_chip_4")!.id, 4);
  });
});
