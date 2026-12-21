import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gameweekBreakdown, type StatLine } from "../services/fpl/playerPointsBreakdown.js";
import {
  LeagueForbiddenError,
  LeagueService,
  LeagueValidationError,
} from "../services/league/leagueService.js";
import { LeagueStatus, MembershipStatus, PaymentStatus } from "../types/index.js";

const line = (over: Partial<StatLine>): StatLine => ({
  gameweekId: 1, fixtureId: 1, minutes: 90, goals: 0, assists: 0, cleanSheet: false,
  yellowCards: 0, redCards: 0, saves: 0, goalsConceded: 0, ownGoals: 0,
  penaltiesSaved: 0, penaltiesMissed: 0, bonus: 0, totalPoints: 2, ...over,
});

describe("gameweekBreakdown (#687)", () => {
  it("splits points by category and sums a double gameweek", () => {
    const [week] = gameweekBreakdown(
      [line({ goals: 1, bonus: 3, totalPoints: 10 }), line({ fixtureId: 2, assists: 1, totalPoints: 6 })],
      "MID"
    );
    assert.equal(week.totalPoints, 16);
    assert.equal(week.breakdown.appearance, 4);
    assert.equal(week.breakdown.goals, 5);
    assert.equal(week.breakdown.assists, 3);
    assert.equal(week.breakdown.bonus, 3);
    assert.equal(week.breakdown.other, 1);
    assert.equal(week.fixtures.length, 2);
  });
});

function fakeDb(league: any, member: any) {
  const calls: string[] = [];
  const db: any = {
    league: {
      findUnique: async () => league,
      update: async () => calls.push("league.update"),
    },
    leagueMember: {
      findUnique: async () => member,
      update: async () => calls.push("member.update"),
      delete: async () => calls.push("member.delete"),
    },
    $transaction: async (run: any) => run(db),
  };
  return { db, calls };
}

const league = (over: object = {}) => ({
  id: "l1", creatorId: "owner", status: LeagueStatus.UPCOMING, entryFee: 0, currentMembers: 3, ...over,
});
const member = (over: object = {}) => ({
  id: "m1", status: MembershipStatus.ACTIVE, paymentStatus: PaymentStatus.PENDING, hasPaid: true, ...over,
});

describe("leaveLeague (#689)", () => {
  it("frees the slot of an upcoming free league", async () => {
    const { db, calls } = fakeDb(league(), member());
    await new LeagueService(db).leaveLeague("l1", "u1");
    assert.deepEqual(calls, ["member.delete", "league.update"]);
  });

  it("keeps the row when leaving an active free league", async () => {
    const { db, calls } = fakeDb(league({ status: LeagueStatus.ACTIVE }), member());
    await new LeagueService(db).leaveLeague("l1", "u1");
    assert.deepEqual(calls, ["member.update"]);
  });

  it("refuses when the entry fee is paid, and for the creator", async () => {
    const paid = fakeDb(league({ entryFee: 10 }), member({ paymentStatus: PaymentStatus.PAYMENT_CONFIRMED }));
    await assert.rejects(() => new LeagueService(paid.db).leaveLeague("l1", "u1"), LeagueValidationError);
    await assert.rejects(() => new LeagueService(paid.db).leaveLeague("l1", "owner"), LeagueForbiddenError);
    assert.deepEqual(paid.calls, []);
  });
});
