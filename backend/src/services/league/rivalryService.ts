/** Career head-to-head record between two managers across every league they share (#595). */
import { prisma } from "../../config/db.js";

export class RivalryError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "RivalryError";
  }
}

export interface SharedLeagueInput {
  leagueId: string;
  leagueName: string;
  /** Points per gameweek id */
  mine: Map<number, number>;
  theirs: Map<number, number>;
  /** Direct H2H fixtures, scored from the viewer's side */
  meetings: Array<{ myScore: number; theirScore: number }>;
}

export interface Record_ {
  wins: number;
  draws: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
}

const emptyRecord = (): Record_ => ({ wins: 0, draws: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 });

function add(record: Record_, mine: number, theirs: number): void {
  if (mine > theirs) record.wins++;
  else if (mine < theirs) record.losses++;
  else record.draws++;
  record.pointsFor += mine;
  record.pointsAgainst += theirs;
}

export function computeRivalry(leagues: SharedLeagueInput[]) {
  const gameweeks = emptyRecord();
  const meetings = emptyRecord();
  // A manager's squad may be entered in several leagues: count each distinct gameweek result once
  const seen = new Set<string>();

  const perLeague = leagues.map((league) => {
    const record = emptyRecord();
    for (const [gw, mine] of league.mine) {
      const theirs = league.theirs.get(gw);
      if (theirs === undefined) continue;
      add(record, mine, theirs);
      const key = `${gw}:${mine}:${theirs}`;
      if (!seen.has(key)) {
        seen.add(key);
        add(gameweeks, mine, theirs);
      }
    }
    for (const m of league.meetings) add(meetings, m.myScore, m.theirScore);
    return { leagueId: league.leagueId, leagueName: league.leagueName, ...record };
  });

  return { sharedLeagues: leagues.length, gameweeks, meetings, leagues: perLeague };
}

export async function getRivalry(userId: string, opponentId: string) {
  if (!opponentId || userId === opponentId) {
    throw new RivalryError("Choose another manager to compare against", 400);
  }
  const members = await prisma.leagueMember.findMany({
    where: { userId: { in: [userId, opponentId] }, status: "ACTIVE" },
    include: { league: true },
  });
  const theirsByLeague = new Map(members.filter((m) => m.userId === opponentId).map((m) => [m.leagueId, m]));
  const shared = members.filter((m) => m.userId === userId && theirsByLeague.has(m.leagueId));
  // Same response for unknown managers, so this cannot be used to probe user ids
  if (shared.length === 0) throw new RivalryError("You share no leagues with this manager", 404);

  const inputs = await Promise.all(
    shared.map(async (me): Promise<SharedLeagueInput> => {
      const them = theirsByLeague.get(me.leagueId)!;
      const range = { gte: me.league.startGameweekId, lte: me.league.endGameweekId };
      const [scores, fixtures] = await Promise.all([
        prisma.squadGameweekScore.findMany({
          where: { squadId: { in: [me.squadId, them.squadId] }, gameweekId: range },
        }),
        prisma.leagueFixture.findMany({
          where: {
            leagueId: me.leagueId,
            isFinished: true,
            OR: [
              { homeMemberId: me.id, awayMemberId: them.id },
              { homeMemberId: them.id, awayMemberId: me.id },
            ],
          },
        }),
      ]);
      const pointsOf = (squadId: string) =>
        new Map(scores.filter((s) => s.squadId === squadId).map((s) => [s.gameweekId, s.points - s.transferCost]));
      return {
        leagueId: me.leagueId,
        leagueName: me.league.name,
        mine: pointsOf(me.squadId),
        theirs: pointsOf(them.squadId),
        meetings: fixtures.flatMap((f) => {
          if (f.homeScore === null || f.awayScore === null) return [];
          const home = f.homeMemberId === me.id;
          return [{ myScore: home ? f.homeScore : f.awayScore, theirScore: home ? f.awayScore : f.homeScore }];
        }),
      };
    })
  );
  return computeRivalry(inputs);
}
