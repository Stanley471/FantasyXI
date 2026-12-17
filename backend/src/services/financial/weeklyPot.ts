/**
 * Manager of the Week side-pot (#596). Everything is allocated in basis points so
 * the result can always be encoded for the Soroban settlement contract.
 */
interface Winner {
  rank: number;
  userId: string;
  username: string;
  stellarAddress: string;
  squadName: string;
  totalPoints: number;
  prizeAmount: number;
}

/** `members` must be in overall ranking order */
export function applyWeeklyPot(
  prizePool: number,
  potBps: number,
  overall: Winner[],
  members: any[],
  scores: Array<{ squadId: string; gameweekId: number; points: number; transferCost: number }>
): Winner[] {
  const poolCents = Math.round(prizePool * 100);
  const gameweeks = [...new Set(scores.map((s) => s.gameweekId))].sort((a, b) => a - b);
  const perWeek = gameweeks.length ? Math.floor(potBps / gameweeks.length) : 0;
  if (perWeek === 0 || overall.length === 0) return overall;

  const bps = new Map<string, number>();
  const credit = (userId: string, value: number) => bps.set(userId, (bps.get(userId) ?? 0) + value);

  for (const gameweek of gameweeks) {
    const week = scores.filter((s) => s.gameweekId === gameweek);
    const net = new Map(week.map((s) => [s.squadId, s.points - s.transferCost]));
    const best = Math.max(...net.values());
    const tied = members.filter((m) => net.get(m.squadId) === best);
    tied.forEach((m, i) => credit(m.userId, Math.floor(perWeek / tied.length) + (i < perWeek % tied.length ? 1 : 0)));
  }

  // Whatever the weeks did not use goes to the overall prizes, in proportion
  const overallBps = 10_000 - [...bps.values()].reduce((a, b) => a + b, 0);
  const shares = overall.map((w) => Math.floor((Math.round(w.prizeAmount * 100) * overallBps) / poolCents));
  shares[0] += overallBps - shares.reduce((a, b) => a + b, 0);
  overall.forEach((w, i) => credit(w.userId, shares[i]));

  const recipients = members.filter((m) => (bps.get(m.userId) ?? 0) > 0);
  let paid = 0;
  return recipients.map((m, i) => {
    const cents = i === recipients.length - 1 ? poolCents - paid : Math.floor((poolCents * bps.get(m.userId)!) / 10_000);
    paid += cents;
    return {
      rank: overall.find((w) => w.userId === m.userId)?.rank ?? members.indexOf(m) + 1,
      userId: m.userId,
      username: m.user?.username || "Unknown",
      stellarAddress: m.stellarAddress || "PENDING_WALLET_LINK",
      squadName: m.squad?.name || "Squad",
      totalPoints: m.squad?.totalPoints || 0,
      prizeAmount: cents / 100,
    };
  });
}
