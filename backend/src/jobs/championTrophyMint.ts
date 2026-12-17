import { championTrophyService } from "../services/financial/championTrophyService.js";

export const CHAMPION_TROPHY_MINT_JOB_NAME = "champion-trophy-mint";
export const CHAMPION_TROPHY_MINT_CRON = "*/10 * * * *";

/** Retries due trophy mints and backfills completed leagues missed on deploy. */
export async function runChampionTrophyMintJob() {
  return championTrophyService.processCompletedLeagues();
}
