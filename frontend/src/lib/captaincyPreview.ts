import type { LocalSquadPlayer } from "@/store/teamStore";

export type CaptaincyRole = "captain" | "vice-captain";

export interface CaptaincySwapPreviewModel {
  targetPlayerId: number;
  role: CaptaincyRole;
  currentCaptain: LocalSquadPlayer | null;
  currentViceCaptain: LocalSquadPlayer | null;
  proposedCaptain: LocalSquadPlayer | null;
  proposedViceCaptain: LocalSquadPlayer | null;
  isSwap: boolean;
  changed: boolean;
  isLocked: boolean;
  lockReason: string | null;
  valid: boolean;
  errors: string[];
}

/**
 * Builds the same armband-swap preview shown by the backend preview endpoint.
 * The client uses it immediately for a responsive pitch preview, while the
 * backend remains the authoritative deadline and ownership check.
 */
export function buildCaptaincySwapPreview(
  players: LocalSquadPlayer[],
  targetPlayerId: number,
  role: CaptaincyRole,
  deadline: string | null,
  now: number = Date.now()
): CaptaincySwapPreviewModel {
  const currentCaptain = players.find((player) => player.isCaptain) ?? null;
  const currentViceCaptain = players.find((player) => player.isViceCaptain) ?? null;
  const target = players.find((player) => player.playerId === targetPlayerId) ?? null;

  let proposedCaptainId = currentCaptain?.playerId ?? null;
  let proposedViceCaptainId = currentViceCaptain?.playerId ?? null;

  if (role === "captain") {
    proposedCaptainId = targetPlayerId;
    if (targetPlayerId === currentViceCaptain?.playerId) {
      proposedViceCaptainId = currentCaptain?.playerId ?? null;
    } else if (proposedViceCaptainId === proposedCaptainId) {
      proposedViceCaptainId = currentCaptain?.playerId ?? null;
    }
  } else {
    proposedViceCaptainId = targetPlayerId;
    if (targetPlayerId === currentCaptain?.playerId) {
      proposedCaptainId = currentViceCaptain?.playerId ?? null;
    } else if (proposedCaptainId === proposedViceCaptainId) {
      proposedCaptainId = currentViceCaptain?.playerId ?? null;
    }
  }

  const proposedCaptain = players.find((player) => player.playerId === proposedCaptainId) ?? null;
  const proposedViceCaptain =
    players.find((player) => player.playerId === proposedViceCaptainId) ?? null;
  const isLocked = Boolean(deadline && new Date(deadline).getTime() <= now);
  const lockReason = isLocked
    ? "The gameweek deadline has passed. Captaincy changes are locked."
    : null;

  const errors: string[] = [];
  if (lockReason) errors.push(lockReason);
  if (!target) errors.push("Selected player is not in this squad");
  if (target && !target.isStarter) errors.push("Captain and vice-captain must be in the starting XI");
  if (!proposedCaptain) errors.push("A captain must be selected");
  if (!proposedViceCaptain) errors.push("A vice-captain must be selected");
  if (
    proposedCaptain &&
    proposedViceCaptain &&
    proposedCaptain.playerId === proposedViceCaptain.playerId
  ) {
    errors.push("Captain and vice-captain must be different players");
  }
  if (proposedCaptain && !proposedCaptain.isStarter) {
    errors.push("Captain must be in the starting XI");
  }
  if (proposedViceCaptain && !proposedViceCaptain.isStarter) {
    errors.push("Vice-captain must be in the starting XI");
  }

  const changed =
    (currentCaptain?.playerId ?? null) !== proposedCaptainId ||
    (currentViceCaptain?.playerId ?? null) !== proposedViceCaptainId;
  const isSwap = Boolean(
    currentCaptain &&
      currentViceCaptain &&
      proposedCaptainId === currentViceCaptain.playerId &&
      proposedViceCaptainId === currentCaptain.playerId
  );

  return {
    targetPlayerId,
    role,
    currentCaptain,
    currentViceCaptain,
    proposedCaptain,
    proposedViceCaptain,
    isSwap,
    changed,
    isLocked,
    lockReason,
    valid: errors.length === 0,
    errors,
  };
}

export function captaincyPlayerName(player: LocalSquadPlayer | null): string {
  if (!player) return "None";
  return player.player.displayName || `${player.player.firstName} ${player.player.lastName}`;
}
