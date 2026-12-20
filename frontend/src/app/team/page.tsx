"use client";

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { api, ApiError } from "@/lib/api";
import { isOfflineError, loadSquadSnapshot, saveSquadSnapshot } from "@/lib/offlineStore";
import { flushOfflineQueue } from "@/lib/offlineSyncCoordinator";
import {
  resolveTransferConflicts,
  subscribeTransferConflicts,
  type JournalSyncOutcome,
} from "@/lib/transferJournalSync";
import type { MergeResolutionMap } from "@/lib/mergeResolver";
import { TransferConflictModal } from "@/components/team/TransferConflictModal";
import { RateMyTeamModal } from "@/components/team/RateMyTeamModal";
import { DoubleGameweekAdvisorModal } from "@/components/team/DoubleGameweekAdvisorModal";
import {
  enqueueSquadMutation,
  getQueuedMutations,
  getQueuedMutationCount,
  hasUnsyncedMutations,
  removeQueuedMutation,
  updateQueuedMutationRevision,
  type QueuedSquadMutation,
} from "@/lib/offlineQueue";
import { registerServiceWorker } from "@/lib/pushNotifications";
import { useOnlineStatus } from "@/lib/useOnlineStatus";
import { Squad, Player, Position, SQUAD_RULES, SQUAD_NAME_MAX_LENGTH, ChipType, SquadChipUsage, Fixture, Gameweek, PlayerGameweekStats } from "@/types";
import { Pitch } from "@/components/pitch/Pitch";
import { Bench } from "@/components/pitch/Bench";
import { FormationBuilder } from "@/components/pitch/FormationBuilder";
import { BudgetBar } from "@/components/team/BudgetBar";
import { CountdownTimer } from "@/components/team/CountdownTimer";
import { PlayerFormSparkline } from "@/components/team/PlayerFormSparkline";
import {
  opponentByGameweekId,
  toFormTrendPoints,
  type FormTrendPoint,
} from "@/lib/sparkline";
import { PlayerPickerModal } from "@/components/team/PlayerPickerModal";
import {
  KeyboardShortcutHint,
  SQUAD_SHORTCUTS,
  isEditableEventTarget,
} from "@/components/team/KeyboardShortcutHint";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { validateCompleteSquad, detectFormation } from "@/lib/formation";
import { useSquadSolver } from "@/hooks/useSquadSolver";
import {
  IconCheck,
  IconAlertCircle,
  IconSwap,
  IconChart,
  IconCrown,
} from "@/components/ui/Icons";
import { Button } from "@/components/ui/Button";
import { PositionBadge } from "@/components/ui/Badge";
import { useToast } from "@/context/ToastContext";
import {
  DndContext,
  PointerSensor,
  rectIntersection,
  useSensor,
  useSensors,
  DragEndEvent,
  DragStartEvent,
  DragOverlay,
} from "@dnd-kit/core";

import { useTeamStore, LocalSquadPlayer, buildSquadPayload } from "@/store/teamStore";
import { PlayerCard } from "@/components/pitch/PlayerCard";
import { SquadShareExporter } from "@/components/team/SquadShareExporter";
import { CaptaincySwapPreview } from "@/components/team/CaptaincySwapPreview";
import {
  buildCaptaincySwapPreview,
  type CaptaincyRole,
  type CaptaincySwapPreviewModel,
} from "@/lib/captaincyPreview";

export default function TeamPage() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const { toast } = useToast();

  const {
    squadId, setSquadId,
    squadName, setSquadName,
    players, setPlayers,
    selectedPlayerId, setSelectedPlayerId,
    activeDragPlayer, setActiveDragPlayer,
    substitutionFeedback, setSubstitutionFeedback,
    activeModalState, setActiveModalState,
    handleSwap, handleSetCaptain, handleSetViceCaptain,
    setOwnerId, hydrateFromSquad, persistLineupOffline, recordTransfer
  } = useTeamStore();

  const { validateSquad: solveSquad } = useSquadSolver();
  const [, setSolverResult] = useState<{ valid: boolean; errors: string[] } | null>(null);

  useEffect(() => {
    const solverPayload = players.map((p) => ({
      id: p.playerId,
      position: p.player.position,
      teamId: p.player.teamId,
      price: p.player.price,
      isStarter: p.isStarter,
    }));
    solveSquad(solverPayload)
      .then((res) => setSolverResult(res))
      .catch(() => {});
  }, [players, solveSquad]);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isOnline = useOnlineStatus();
  const [offlineSnapshotAt, setOfflineSnapshotAt] = useState<string | null>(null);
  const [queuedMutationsCount, setQueuedMutationsCount] = useState<number>(0);
  const [squadRevision, setSquadRevision] = useState<string | undefined>();
  const [conflictMutation, setConflictMutation] = useState<QueuedSquadMutation | null>(null);
  const [isSyncingOfflineQueue, setIsSyncingOfflineQueue] = useState<boolean>(false);
  // 3-way merge conflicts from the offline transfer journal (issue #457).
  const [transferConflict, setTransferConflict] = useState<
    Extract<JournalSyncOutcome, { status: "conflicts" }> | null
  >(null);

  // The journal sync notifies here when a reconnect leaves conflicts to resolve.
  useEffect(
    () => subscribeTransferConflicts((outcome) => setTransferConflict(outcome)),
    []
  );
  const showingSnapshot = useRef(false);
  const userId = user?.id;

  // Refresh queued mutations count
  const refreshQueueCount = async () => {
    try {
      const [count, queued] = await Promise.all([getQueuedMutationCount(), getQueuedMutations()]);
      setQueuedMutationsCount(count);
      setConflictMutation(queued.find((mutation) => mutation.status === "conflict") ?? null);
    } catch {
      // Ignore in unsupported environments
    }
  };

  // Toasts, retries and conflict rollback are handled by the sync coordinator
  const handleManualSync = async (_isAuto = false) => {
    if (isSyncingOfflineQueue) return;
    setIsSyncingOfflineQueue(true);
    try {
      await flushOfflineQueue();
      await refreshQueueCount();
    } catch (err) {
      console.error("Failed to sync queued mutations:", err);
    } finally {
      setIsSyncingOfflineQueue(false);
    }
  };

  const useServerSquadVersion = async () => {
    if (!conflictMutation) return;
    await removeQueuedMutation(conflictMutation.id);
    setConflictMutation(null);
    await refreshQueueCount();
    window.location.reload();
  };

  const keepOfflineSquadVersion = async () => {
    if (!conflictMutation?.serverRevision) return;
    await updateQueuedMutationRevision(conflictMutation.id, conflictMutation.serverRevision);
    setConflictMutation(null);
    await handleManualSync(false);
  };

  // Listen to queue changes, SW messages, and register SW
  useEffect(() => {
    refreshQueueCount();
    registerServiceWorker().catch(() => {});

    const handleQueueChange = () => {
      refreshQueueCount();
    };

    window.addEventListener("offline-queue-change", handleQueueChange);
    return () => window.removeEventListener("offline-queue-change", handleQueueChange);
  }, []);

  // Offline lineup edits are queued for this manager (issue #334)
  useEffect(() => {
    setOwnerId(userId ?? null);
  }, [userId, setOwnerId]);

  // Wildcard chip state
  const [isWildcardActive, setIsWildcardActive] = useState<boolean>(false);
  const [currentGameweek, setCurrentGameweek] = useState<{ id: number; name: string; deadline: string } | null>(null);
  const [isDeadlinePassed, setIsDeadlinePassed] = useState(false);
  const [chipUsages, setChipUsages] = useState<SquadChipUsage[]>([]);
  const [isActivatingChip, setIsActivatingChip] = useState<boolean>(false);
  const [captaincyPreview, setCaptaincyPreview] = useState<CaptaincySwapPreviewModel | null>(null);
  const [isRateMyTeamOpen, setIsRateMyTeamOpen] = useState(false);
  const [isDgwAdvisorOpen, setIsDgwAdvisorOpen] = useState(false);

  // Load existing squad
  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace("/login?returnTo=/team");
      return;
    }
    if (!isAuthenticated || !userId) return;

    let cancelled = false;

    const applySquads = (squads: Squad[]) => {
      if (squads.length > 0) hydrateFromSquad(squads[0]);
      if (squads.length === 0) return;
      const s = squads[0];
      setSquadId(s.id);
      setSquadName(s.name);
      setSquadRevision(s.updatedAt);

      if (s.players && s.players.length > 0) {
        const mapped: LocalSquadPlayer[] = s.players
          .filter((sp) => sp.player)
          .map((sp) => ({
            id: sp.id,
            playerId: sp.playerId,
            player: sp.player!,
            isStarter: sp.isStarter,
            isCaptain: sp.isCaptain,
            isViceCaptain: sp.isViceCaptain,
            positionOrder: sp.positionOrder,
          }));
        setPlayers(mapped);
      }
    };

    async function loadSquad() {
      setIsLoading(true);
      try {
        const [squadRes, gameweekRes] = await Promise.all([
          api.get<{ success: boolean; data: Squad[] }>("/api/v1/squads/me"),
          api.get<{ success: boolean; data: { id: number; name: string; deadline: string } | null }>("/api/v1/gameweeks/current"),
        ]);
        if (cancelled) return;

        const pendingSnapshot = (await hasUnsyncedMutations(userId!)) ? loadSquadSnapshot(userId!) : null;
        if (cancelled) return;

        if (pendingSnapshot) {
          applySquads(pendingSnapshot.squads);
        } else if (squadRes?.data) {
          saveSquadSnapshot(userId!, squadRes.data);
          applySquads(squadRes.data);

          if (squadRes.data[0]?.chipUsages) {
            setChipUsages(squadRes.data[0].chipUsages);
          }
        }

        if (gameweekRes?.data) {
          setCurrentGameweek({
            id: gameweekRes.data.id,
            name: gameweekRes.data.name,
            deadline: gameweekRes.data.deadline,
          });
        }

        showingSnapshot.current = false;
        setOfflineSnapshotAt(null);
      } catch (err) {
        if (cancelled) return;
        const snapshot = isOfflineError(err) ? loadSquadSnapshot(userId!) : null;
        if (snapshot) {
          applySquads(snapshot.squads);
          showingSnapshot.current = true;
          setOfflineSnapshotAt(snapshot.savedAt);
        } else if (isOfflineError(err)) {
          setErrorMessage("You are offline and this device has no saved copy of your squad yet.");
        } else {
          console.error("Failed to load user squad:", err);
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    loadSquad();

    const handleOnline = () => {
      if (showingSnapshot.current) {
        setErrorMessage(null);
        loadSquad();
      }
    };
    window.addEventListener("online", handleOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", handleOnline);
    };
  }, [isAuthenticated, authLoading, router, userId, hydrateFromSquad, setPlayers, setSquadId, setSquadName]);

  // Derived state
  const starters = players
    .filter((p) => p.isStarter)
    .sort((a, b) => a.positionOrder - b.positionOrder);

  const totalSpent = players.reduce((sum, p) => sum + (p.player?.price || 0), 0);
  const remainingBudgetTenths = SQUAD_RULES.STARTING_BUDGET * 10 - totalSpent;

  // Club player counts
  const clubCounts: Record<number, number> = {};
  players.forEach((p) => {
    if (p.player?.teamId) {
      clubCounts[p.player.teamId] = (clubCounts[p.player.teamId] || 0) + 1;
    }
  });

  // Validation
  const validation = validateCompleteSquad(players);
  const canSave =
    players.length === 15 &&
    validation.valid &&
    totalSpent <= SQUAD_RULES.STARTING_BUDGET * 10 &&
    !isDeadlinePassed;

  // Selected player object
  const selectedPlayer = players.find((p) => p.playerId === selectedPlayerId);

  // Form trend for the Player Details modal: last-5-gameweeks points plus the
  // opponent faced each gameweek, from the player detail and fixtures APIs.
  // Each fetch degrades independently so a fixtures failure still shows points.
  // No state is set synchronously here: `formPlayerId` records which player
  // the shown trend belongs to (async callbacks only), and loading is derived
  // from whether it matches the selected player, so switching players shows
  // the skeleton instead of the previous player's trend.
  const [playerFormTrend, setPlayerFormTrend] = useState<FormTrendPoint[]>([]);
  const [formPlayerId, setFormPlayerId] = useState<number | null>(null);

  useEffect(() => {
    if (!selectedPlayer) return;
    let cancelled = false;
    const playerId = selectedPlayer.playerId;
    const teamId = selectedPlayer.player.teamId;
    const playerRequest = api
      .get<{
        success: boolean;
        data: Player & {
          gameweekStats?: Array<PlayerGameweekStats & { gameweek?: Gameweek }>;
        };
      }>(`/api/v1/players/${playerId}`)
      .catch(() => null);
    const fixturesRequest = api
      .get<{ success: boolean; data: Fixture[] }>(
        `/api/v1/fixtures?teamId=${teamId}`
      )
      .catch(() => null);
    Promise.all([playerRequest, fixturesRequest]).then(
      ([playerRes, fixtureRes]) => {
        if (cancelled) return;
        const stats = playerRes?.data?.gameweekStats ?? [];
        const fixtures = Array.isArray(fixtureRes?.data) ? fixtureRes.data : [];
        setPlayerFormTrend(
          toFormTrendPoints(stats, opponentByGameweekId(fixtures, teamId))
        );
        setFormPlayerId(playerId);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [selectedPlayer]);

  const isPlayerFormLoading =
    selectedPlayer !== undefined && formPlayerId !== selectedPlayer.playerId;

  const handlePreviewCaptaincy = (playerId: number, role: CaptaincyRole) => {
    const effectiveDeadline = isDeadlinePassed
      ? new Date(0).toISOString()
      : currentGameweek?.deadline ?? null;
    const preview = buildCaptaincySwapPreview(players, playerId, role, effectiveDeadline);
    setCaptaincyPreview(preview);
    setSelectedPlayerId(null);

    if (squadId && isOnline) {
      api
        .post<{
          success: boolean;
          data: {
            locked: boolean;
            lockReason: string | null;
            valid: boolean;
            errors: string[];
          };
        }>(`/api/v1/squads/${squadId}/captaincy/preview`, {
          ...(role === "captain" ? { captainId: playerId } : { viceCaptainId: playerId }),
        })
        .then((response) => {
          if (!response?.data) return;
          setCaptaincyPreview((current) =>
            current &&
            current.targetPlayerId === playerId &&
            current.role === role
              ? {
                  ...current,
                  isLocked: response.data.locked,
                  lockReason: response.data.lockReason,
                  valid: response.data.valid,
                  errors: response.data.errors,
                }
              : current
          );
        })
        .catch(() => {
          // The local preview remains usable while offline; saving still validates server-side.
        });
    }
  };

  const handleConfirmCaptaincyPreview = () => {
    if (!captaincyPreview || !captaincyPreview.valid || captaincyPreview.isLocked) return;
    if (captaincyPreview.role === "captain") {
      handleSetCaptain(captaincyPreview.targetPlayerId);
    } else {
      handleSetViceCaptain(captaincyPreview.targetPlayerId);
    }
    setCaptaincyPreview(null);
    toast.info("Captaincy preview applied. Save your squad to confirm the change.");
  };

  // DND Handlers
  // PointerSensor (#462) unifies mouse and touch through pointer events so
  // one drag gesture works on desktop cursors and touch devices alike.
  // An 8px activation distance keeps taps/clicks from starting a drag.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    })
  );

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const player = players.find((p) => String(p.playerId) === String(active.id));
    if (player) {
      setActiveDragPlayer(player);
      setSubstitutionFeedback(null);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragPlayer(null);
    const { active, over } = event;

    if (over && active.id !== over.id) {
      const activeIdNum = Number(active.id);
      const overIdNum = Number(over.id);

      if (!isNaN(activeIdNum) && !isNaN(overIdNum)) {
        // A rejected swap leaves rejectedSwap in the store, so the dragged
        // card snaps back with the contextual warning (#462).
        handleSwap(activeIdNum, overIdNum);
      }
      setSelectedPlayerId(null);
    }
  };

  const handleDragCancel = () => {
    setActiveDragPlayer(null);
  };

  // Auto-pick balanced squad logic
  const handleAutoPick = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.get<{
        success: boolean;
        data: { players: Player[] } | Player[];
      }>("/api/v1/players?limit=100&sortBy=totalPoints&sortOrder=desc");

      const data = res?.data;
      const pool: Player[] = Array.isArray(data)
        ? data
        : data && typeof data === "object" && "players" in data && Array.isArray((data as { players: Player[] }).players)
          ? (data as { players: Player[] }).players
          : [];

      if (pool.length < 15) {
        setErrorMessage("Not enough players in database to auto-draft a squad.");
        return;
      }

      const picked: Player[] = [];
      const teamCounts: Record<number, number> = {};

      const pickPosition = (pos: Position, count: number) => {
        const available = pool.filter((p) => p.position === pos);
        let pickedForPos = 0;
        for (const p of available) {
          if (pickedForPos >= count) break;
          const currentCount = teamCounts[p.teamId] || 0;
          if (currentCount < 3) {
            picked.push(p);
            teamCounts[p.teamId] = currentCount + 1;
            pickedForPos++;
          }
        }
      };

      pickPosition(Position.GKP, 2);
      pickPosition(Position.DEF, 5);
      pickPosition(Position.MID, 5);
      pickPosition(Position.FWD, 3);

      if (picked.length === 15) {
        const gks = picked.filter((p) => p.position === Position.GKP);
        const defs = picked.filter((p) => p.position === Position.DEF);
        const mids = picked.filter((p) => p.position === Position.MID);
        const fwds = picked.filter((p) => p.position === Position.FWD);

        const newPlayers: LocalSquadPlayer[] = [];

        newPlayers.push({
          playerId: gks[0].id,
          player: gks[0],
          isStarter: true,
          isCaptain: false,
          isViceCaptain: false,
          positionOrder: 1,
        });

        defs.slice(0, 4).forEach((p, i) => {
          newPlayers.push({
            playerId: p.id,
            player: p,
            isStarter: true,
            isCaptain: false,
            isViceCaptain: false,
            positionOrder: 2 + i,
          });
        });

        mids.slice(0, 4).forEach((p, i) => {
          newPlayers.push({
            playerId: p.id,
            player: p,
            isStarter: true,
            isCaptain: i === 0,
            isViceCaptain: false,
            positionOrder: 6 + i,
          });
        });

        fwds.slice(0, 2).forEach((p, i) => {
          newPlayers.push({
            playerId: p.id,
            player: p,
            isStarter: true,
            isCaptain: false,
            isViceCaptain: i === 0,
            positionOrder: 10 + i,
          });
        });

        newPlayers.push({
          playerId: gks[1].id,
          player: gks[1],
          isStarter: false,
          isCaptain: false,
          isViceCaptain: false,
          positionOrder: 12,
        });
        newPlayers.push({
          playerId: defs[4].id,
          player: defs[4],
          isStarter: false,
          isCaptain: false,
          isViceCaptain: false,
          positionOrder: 13,
        });
        newPlayers.push({
          playerId: mids[4].id,
          player: mids[4],
          isStarter: false,
          isCaptain: false,
          isViceCaptain: false,
          positionOrder: 14,
        });
        newPlayers.push({
          playerId: fwds[2].id,
          player: fwds[2],
          isStarter: false,
          isCaptain: false,
          isViceCaptain: false,
          positionOrder: 15,
        });

        setPlayers(newPlayers);
        setSelectedPlayerId(null);
        toast.info("Auto-drafted a balanced squad! Review tactics before saving.");
      }
    } catch (err) {
      console.error("Auto-pick error:", err);
      const msg = "Failed to auto-generate squad. Please try picking manually.";
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  };

  // Transfer player (replace with someone from picker)
  const handleReplacePlayer = (newPlayer: Player) => {
    const replacing = activeModalState.replacingPlayer;
    if (!replacing) return;

    const replacingLocal = players.find((p) => p.playerId === replacing.id);
    setPlayers((prev) => {
      const idx = prev.findIndex((p) => p.playerId === replacing.id);
      if (idx === -1) return prev;

      const clone = [...prev];
      clone[idx] = {
        ...clone[idx],
        playerId: newPlayer.id,
        player: newPlayer,
      };
      return clone;
    });

    // Offline: record the transfer in the journal for the 3-way merge.
    if (!isOnline && replacingLocal) recordTransfer(newPlayer, replacingLocal);

    setSelectedPlayerId(null);
  };

  // Applies the manager's per-conflict choices and resumes the journal sync.
  const handleResolveTransferConflicts = async (resolutions: MergeResolutionMap) => {
    if (!transferConflict) return;
    const pending = transferConflict;
    setTransferConflict(null);
    try {
      const outcome = await resolveTransferConflicts({
        squadId,
        userId: userId ?? null,
        squadName,
        conflicts: pending.conflicts,
        resolutions,
        base: pending.base,
        local: pending.local,
        remote: pending.remote,
        merged: pending.merged,
      });
      if (outcome.status === "synced") {
        toast.success("Offline transfers synced after resolving the conflicts.");
      } else if (outcome.status === "held") {
        toast.info("Your draft is saved on this device for the next gameweek.");
      } else {
        toast.info("Offline draft discarded; the server squad stands.");
      }
      await refreshQueueCount();
    } catch {
      toast.error("Couldn't apply the resolutions. Your draft is still saved on this device.");
    }
  };

  // Save changes to backend with optimistic rollback or offline queue
  const handleSaveSquad = async () => {
    if (!canSave) return;

    const payload = buildSquadPayload(squadName, players);

    if (!isOnline) {
      setIsSaving(true);
      setErrorMessage(null);
      try {
        if (!(await persistLineupOffline())) {
          await enqueueSquadMutation({
            squadId,
            userId,
            action: squadId ? "update" : "create",
            payload,
            baseRevision: squadRevision,
          });
        }

        if (userId) {
          saveSquadSnapshot(userId, [
            {
              id: squadId || "0",
              userId,
              name: payload.name,
              players: players.map((p, idx) => ({
                id: p.id || idx + 1,
                squadId: squadId || "0",
                playerId: p.playerId,
                isStarter: p.isStarter,
                isCaptain: p.isCaptain,
                isViceCaptain: p.isViceCaptain,
                positionOrder: idx + 1,
                player: p.player,
              })),
            } as unknown as Squad,
          ]);
        }

        await refreshQueueCount();
        const msg = "Offline: squad changes queued for background sync.";
        setSaveSuccessMsg(msg);
        toast.info(msg);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Failed to queue squad changes locally.";
        setErrorMessage(msg);
        toast.error(msg);
      } finally {
        setIsSaving(false);
      }
      return;
    }

    setIsSaving(true);
    setErrorMessage(null);
    setSaveSuccessMsg(null);

    const previousPlayers: LocalSquadPlayer[] = players.map((p) => ({ ...p, player: { ...p.player } }));

    try {
      if (squadId) {
        try {
          const response = await api.put<{ success: boolean; data: Squad }>(`/api/v1/squads/${squadId}`, {
            ...payload,
            expectedUpdatedAt: squadRevision,
          });
          setSquadRevision(response.data.updatedAt);
          const msg = "Squad lineup and tactics updated successfully!";
          setSaveSuccessMsg(msg);
          toast.success(msg);
        } catch (err: unknown) {
          const msg =
            err instanceof ApiError
              ? err.message || "Failed to save squad."
              : err instanceof Error
                ? err.message
                : "An unexpected error occurred while saving squad.";
          setPlayers(previousPlayers);
          setErrorMessage(msg);
          toast.error(msg);
        }
      } else {
        const createPayload = {
          ...payload,
          userId: user?.id,
        };
        try {
          const res = await api.post<{ success: boolean; data: Squad }>(
            "/api/v1/squads",
            createPayload
          );
          if (res?.data?.id) {
            setSquadId(res.data.id);
          }
          const msg = "Squad created and registered in FantasyXI!";
          setSaveSuccessMsg(msg);
          toast.success(msg);
        } catch (err: unknown) {
          const msg =
            err instanceof ApiError
              ? err.message || "Failed to create squad."
              : err instanceof Error
                ? err.message
                : "An unexpected error occurred while creating squad.";
          setPlayers(previousPlayers);
          setErrorMessage(msg);
          toast.error(msg);
        }
      }
    } finally {
      setIsSaving(false);
    }
  };

  // Activate Wildcard chip
  const handleActivateWildcard = async () => {
    if (!squadId || !currentGameweek || !isOnline) {
      setErrorMessage("Cannot activate Wildcard: squad ID or current gameweek not available, or you are offline.");
      return;
    }

    setIsActivatingChip(true);
    setErrorMessage(null);

    try {
      await api.post(`/api/v1/squads/${squadId}/chip`, {
        chipType: ChipType.WILDCARD,
        gameweekId: currentGameweek.id,
      });

      setIsWildcardActive(true);
      const newUsage: SquadChipUsage = {
        id: Date.now(),
        squadId,
        gameweekId: currentGameweek.id,
        chipType: ChipType.WILDCARD,
        season: new Date().getFullYear().toString(),
        usedAt: new Date().toISOString(),
      };
      setChipUsages([...chipUsages, newUsage]);

      toast.success("Wildcard activated! All transfers this gameweek are free.");
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.message || "Failed to activate Wildcard."
          : err instanceof Error
            ? err.message
            : "An unexpected error occurred while activating Wildcard.";
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsActivatingChip(false);
    }
  };

  // Check if Wildcard is already active for current gameweek
  useEffect(() => {
    if (currentGameweek && chipUsages.length > 0) {
      const wildcardForGameweek = chipUsages.find(
        (usage) => usage.chipType === ChipType.WILDCARD && usage.gameweekId === currentGameweek.id
      );
      setIsWildcardActive(!!wildcardForGameweek);
    }
  }, [currentGameweek, chipUsages]);

  // Keyboard shortcuts for Squad Transfer and Lineup controls (#699)
  useEffect(() => {
    const openTransferForSelected = () => {
      if (selectedPlayer) {
        setActiveModalState({
          isOpen: true,
          requiredPosition: selectedPlayer.player.position,
          replacingPlayer: selectedPlayer.player,
        });
        setSelectedPlayerId(null);
      } else {
        setActiveModalState({
          isOpen: true,
          requiredPosition: null,
          replacingPlayer: null,
        });
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        if (canSave && !isSaving) {
          event.preventDefault();
          void handleSaveSquad();
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;
      if (activeModalState.isOpen) return;

      const key = event.key.toLowerCase();
      if (selectedPlayer) {
        if (key === "escape") {
          event.preventDefault();
          setSelectedPlayerId(null);
        } else if (key === "t") {
          event.preventDefault();
          openTransferForSelected();
        } else if (key === "c" && selectedPlayer.isStarter) {
          event.preventDefault();
          handlePreviewCaptaincy(selectedPlayer.playerId, "captain");
        } else if (key === "v" && selectedPlayer.isStarter) {
          event.preventDefault();
          handlePreviewCaptaincy(selectedPlayer.playerId, "vice-captain");
        }
        return;
      }

      if (key === "t") {
        event.preventDefault();
        openTransferForSelected();
      } else if (key === "a" && !isLoading) {
        event.preventDefault();
        void handleAutoPick();
      }
    };

    const handleOpenTransferEvent = () => openTransferForSelected();

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("open-transfer-modal", handleOpenTransferEvent);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("open-transfer-modal", handleOpenTransferEvent);
    };
  });

  if (isLoading) {
    return (
      <DndContext sensors={sensors} collisionDetection={rectIntersection} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
        <div className="space-y-6 pb-12">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white border border-slate-200/80 p-6 sm:p-7 rounded-3xl shadow-sm">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                  Tactical Pitch
                </span>
                <span className="text-xs font-mono text-slate-400">&bull; Gameweek Lineup</span>
              </div>
              <div className="h-8 w-40 rounded-xl bg-slate-100 animate-pulse border border-slate-200" />
            </div>
            <div className="flex items-center gap-2 text-xs font-mono">
              <span className="text-slate-500 uppercase tracking-wider text-[11px] font-bold">Formation</span>
              <span className="h-6 w-14 rounded-xl bg-slate-100 border border-slate-200 animate-pulse" />
            </div>
          </div>

          <BudgetBar
            onAutoPick={handleAutoPick}
            onReset={() => {
              setPlayers([]);
              setSelectedPlayerId(null);
            }}
            isSaving={isSaving}
            onSave={handleSaveSquad}
            canSave={canSave}
          />

          <ErrorBoundary name="TeamBuilderPitch" fallbackTitle="Pitch tactical view failed to render">
            <Pitch isLoading />
          </ErrorBoundary>
          <ErrorBoundary name="TeamBuilderBench" fallbackTitle="Substitute bench failed to render">
            <Bench isLoading />
          </ErrorBoundary>
        </div>
      </DndContext>
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={rectIntersection} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
      <div className="space-y-6 pb-12">
        {/* Top Header & Squad Name */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white border border-slate-200/80 p-6 sm:p-7 rounded-3xl shadow-sm">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                Tactical Pitch
              </span>
              <span className="text-xs font-mono text-slate-400">&bull; Gameweek Lineup</span>
            </div>
            <div className="flex items-center gap-3">
              <input
                type="text"
                value={squadName}
                onChange={(e) => setSquadName(e.target.value.slice(0, SQUAD_NAME_MAX_LENGTH))}
                maxLength={SQUAD_NAME_MAX_LENGTH}
                placeholder="My Fantasy XI"
                aria-describedby="squad-name-counter"
                className="text-xl sm:text-2xl font-black text-slate-900 bg-transparent border-b border-dashed border-slate-300 hover:border-emerald-600 focus:border-emerald-600 focus:outline-none uppercase tracking-tight"
              />
              <span
                id="squad-name-counter"
                className={`text-[11px] font-mono shrink-0 ${
                  squadName.length >= SQUAD_NAME_MAX_LENGTH ? "text-rose-500 font-bold" : "text-slate-400"
                }`}
              >
                {squadName.length}/{SQUAD_NAME_MAX_LENGTH}
              </span>
            </div>
          </div>

          {/* Formation & Rules status */}
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
            {currentGameweek && (
              <CountdownTimer deadline={currentGameweek.deadline} onExpiredChange={setIsDeadlinePassed} />
            )}
            <div className="flex items-center gap-2">
              <span className="text-slate-500 uppercase tracking-wider text-[11px] font-bold">Formation</span>
              <span className="text-emerald-700 font-bold text-sm">
                {detectFormation(starters)}
              </span>
            </div>

            {/* Wildcard Chip Toggle */}
            {currentGameweek && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleActivateWildcard}
                  disabled={isWildcardActive || isActivatingChip || !isOnline}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold uppercase tracking-wider transition-all ${
                    isWildcardActive
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-300 cursor-not-allowed"
                      : "bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100"
                  } disabled:opacity-50`}
                  data-testid="wildcard-toggle"
                >
                  {isActivatingChip ? (
                    "Activating..."
                  ) : isWildcardActive ? (
                    "Wildcard Active"
                  ) : (
                    "Activate Wildcard"
                  )}
                </button>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsRateMyTeamOpen(true)}
                disabled={!squadId}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-indigo-800 transition-all hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="rate-my-team-button"
              >
                <IconChart className="h-3.5 w-3.5" />
                Rate My Team
              </button>
              <button
                type="button"
                onClick={() => setIsDgwAdvisorOpen(true)}
                disabled={!squadId}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-amber-800 transition-all hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="dgw-advisor-button"
              >
                <IconCrown className="h-3.5 w-3.5" />
                DGW Advisor
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white border border-slate-200/80 px-5 py-4 rounded-2xl shadow-sm">
          <div>
            <h2 className="text-sm font-black uppercase text-slate-900">Share squad</h2>
            <p className="text-[11px] text-slate-500">Export your active formation as a high-resolution graphic</p>
          </div>
          <SquadShareExporter players={players} squadName={squadName} managerHandle={user?.username ?? "manager"} />
        </div>

        {/* Offline Queue Status Banner */}
        {queuedMutationsCount > 0 && (
          <div
            role="status"
            data-testid="offline-sync-banner"
            className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-900 text-xs shadow-sm animate-fadeIn"
          >
            <div className="flex items-center gap-3">
              <IconAlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
              <span className="font-semibold">
                {conflictMutation
                  ? "An offline lineup edit needs conflict resolution"
                  : `${queuedMutationsCount} squad change${queuedMutationsCount === 1 ? "" : "s"} queued for sync`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleManualSync(false)}
              disabled={isSyncingOfflineQueue || !isOnline || Boolean(conflictMutation)}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold uppercase tracking-wider text-[11px] transition-all disabled:opacity-50 flex items-center gap-1.5 self-start sm:self-auto cursor-pointer disabled:cursor-not-allowed shadow-sm"
            >
              {isSyncingOfflineQueue ? "Syncing..." : "Sync Now"}
            </button>
          </div>
        )}

        {conflictMutation && (
          <section
            role="alertdialog"
            aria-labelledby="offline-conflict-title"
            aria-describedby="offline-conflict-description"
            className="rounded-2xl border border-amber-200 bg-amber-50 p-5 space-y-3 shadow-sm"
            data-testid="offline-conflict-dialog"
          >
            <h2 id="offline-conflict-title" className="text-sm font-bold text-amber-950">Your squad changed elsewhere</h2>
            <p id="offline-conflict-description" className="text-xs text-amber-800">
              Another update reached the server while this device was offline. Use the current server squad or retry your lineup against its latest revision.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={useServerSquadVersion}
                disabled={!isOnline}
                className="rounded-xl bg-slate-800 px-3 py-2 text-xs font-bold text-white hover:bg-slate-900 disabled:opacity-50"
              >
                Use server version
              </button>
              <button
                type="button"
                onClick={keepOfflineSquadVersion}
                disabled={!isOnline || !conflictMutation.serverRevision}
                className="rounded-xl bg-amber-100 border border-amber-300 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-200 disabled:opacity-50"
              >
                Keep my offline changes
              </button>
            </div>
          </section>
        )}

        {/* Offline transfer journal conflicts (issue #457): server vs local draft */}
        <TransferConflictModal
          open={transferConflict !== null}
          conflicts={transferConflict?.conflicts ?? []}
          squadName={squadName}
          onResolve={handleResolveTransferConflicts}
          onCancel={() => setTransferConflict(null)}
        />

        <RateMyTeamModal
          isOpen={isRateMyTeamOpen}
          squadId={squadId}
          gameweekId={currentGameweek?.id ?? null}
          onClose={() => setIsRateMyTeamOpen(false)}
        />

        <DoubleGameweekAdvisorModal
          isOpen={isDgwAdvisorOpen}
          squadId={squadId}
          gameweekId={currentGameweek?.id ?? null}
          onClose={() => setIsDgwAdvisorOpen(false)}
        />

        {/* Offline mode: read-only view of the squad saved on this device */}
        {(offlineSnapshotAt || !isOnline) && queuedMutationsCount === 0 && (
          <div
            role="status"
            className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-center gap-3 text-amber-900 text-xs shadow-sm"
          >
            <IconAlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <span className="font-semibold">
              {offlineSnapshotAt
                ? `Offline mode: showing your squad as saved on this device ${new Date(offlineSnapshotAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.`
                : "You are offline."}{" "}
              Lineup changes will be saved to your local offline queue.
            </span>
          </div>
        )}

        {/* Notifications */}
        {saveSuccessMsg && (
          <div data-testid="save-success" className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-3 text-emerald-900 text-xs shadow-sm animate-fadeIn">
            <IconCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
            <span className="font-semibold">{saveSuccessMsg}</span>
          </div>
        )}

        {errorMessage && (
          <div data-testid="save-error" className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex items-center gap-3 text-rose-900 text-xs shadow-sm animate-shake">
            <IconAlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
            <span className="font-semibold">{errorMessage}</span>
          </div>
        )}

        {substitutionFeedback && (
          <div
            className={`p-4 rounded-2xl flex items-center justify-between gap-3 text-xs shadow-sm animate-fadeIn ${
              substitutionFeedback.type === "success"
                ? "bg-emerald-50 border border-emerald-200 text-emerald-900"
                : "bg-rose-50 border border-rose-200 text-rose-900"
            }`}
          >
            <div className="flex items-center gap-2">
              {substitutionFeedback.type === "success" ? (
                <IconCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
              ) : (
                <IconAlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
              )}
              <span className="font-semibold">{substitutionFeedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSubstitutionFeedback(null)}
              className="text-[10px] text-slate-500 hover:text-slate-800 uppercase font-mono px-2 py-1 rounded-lg hover:bg-slate-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Budget & Squad Constraints Bar */}
        <BudgetBar
          onAutoPick={handleAutoPick}
          onReset={() => {
            setPlayers([]);
            setSelectedPlayerId(null);
          }}
          isSaving={isSaving}
          onSave={handleSaveSquad}
          canSave={canSave}
        />

        {/* Validation Errors Pill if invalid */}
        {!validation.valid && validation.errors.length > 0 && (
          <div data-testid="formation-errors" className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1.5 shadow-sm">
            <div className="font-bold uppercase tracking-wider flex items-center gap-1.5 text-[11px] text-amber-800">
              <IconAlertCircle className="w-3.5 h-3.5" />
              <span>Lineup Constraints Checklist</span>
            </div>
            <ul className="list-disc list-inside space-y-0.5 text-amber-800 font-medium">
              {validation.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {captaincyPreview && (
          <CaptaincySwapPreview
            preview={captaincyPreview}
            onConfirm={handleConfirmCaptaincyPreview}
            onCancel={() => setCaptaincyPreview(null)}
          />
        )}

        {/* Action Modal when player is clicked */}
        {selectedPlayer && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-0 bg-slate-950/60 backdrop-blur-sm animate-fadeIn">
            <div className="bg-white border border-slate-200/90 shadow-2xl rounded-3xl w-full max-w-sm overflow-hidden animate-slideUp sm:animate-zoomIn">
              <div className="p-5 flex items-center gap-4 border-b border-slate-100 bg-slate-50/70">
                <PositionBadge position={selectedPlayer.player.position} size="md" />
                <div className="flex-1 min-w-0">
                  <div className="text-base font-black text-slate-900 truncate uppercase">
                    {selectedPlayer.player.displayName}
                  </div>
                  <div className="text-xs text-slate-500 font-mono mt-0.5">
                    {selectedPlayer.player.team?.shortName || "PL"} &bull; £{(selectedPlayer.player.price / 10).toFixed(1)}m &bull; {selectedPlayer.player.totalPoints} pts
                  </div>
                </div>
              </div>
              <div className="px-5 pt-4">
                <PlayerFormSparkline points={playerFormTrend} loading={isPlayerFormLoading} />
              </div>
              <div className="p-5 grid gap-2.5">
                {selectedPlayer.isStarter && (
                  <>
                    <Button
                      type="button"
                      variant={selectedPlayer.isCaptain ? "primary" : "secondary"}
                      size="md"
                      aria-keyshortcuts={SQUAD_SHORTCUTS.makeCaptain.ariaKeyShortcuts}
                      onClick={() => handlePreviewCaptaincy(selectedPlayer.playerId, "captain")}
                      className="w-full justify-between text-xs font-bold uppercase tracking-wider"
                    >
                      <span>(C) Make Captain</span>
                      <KeyboardShortcutHint
                        keys={SQUAD_SHORTCUTS.makeCaptain.keys}
                        variant={selectedPlayer.isCaptain ? "dark" : "light"}
                        hideOnMobile
                      />
                    </Button>
                    <Button
                      type="button"
                      variant={selectedPlayer.isViceCaptain ? "primary" : "secondary"}
                      size="md"
                      aria-keyshortcuts={SQUAD_SHORTCUTS.makeViceCaptain.ariaKeyShortcuts}
                      onClick={() => handlePreviewCaptaincy(selectedPlayer.playerId, "vice-captain")}
                      className="w-full justify-between text-xs font-bold uppercase tracking-wider"
                    >
                      <span>(V) Make Vice-Captain</span>
                      <KeyboardShortcutHint
                        keys={SQUAD_SHORTCUTS.makeViceCaptain.keys}
                        variant={selectedPlayer.isViceCaptain ? "dark" : "light"}
                        hideOnMobile
                      />
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  aria-keyshortcuts={SQUAD_SHORTCUTS.transferOut.ariaKeyShortcuts}
                  onClick={() => {
                    setActiveModalState({
                      isOpen: true,
                      requiredPosition: selectedPlayer.player.position,
                      replacingPlayer: selectedPlayer.player,
                    });
                    setSelectedPlayerId(null);
                  }}
                  className="w-full justify-between text-xs font-bold uppercase tracking-wider"
                  data-testid="transfer-out-button"
                >
                  <span className="inline-flex items-center">
                    <IconSwap className="w-4 h-4 mr-2 opacity-70" /> Transfer Out
                  </span>
                  <KeyboardShortcutHint keys={SQUAD_SHORTCUTS.transferOut.keys} hideOnMobile />
                </Button>
              </div>
              <div className="p-4 bg-slate-50 border-t border-slate-100">
                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  aria-keyshortcuts={SQUAD_SHORTCUTS.closeModal.ariaKeyShortcuts}
                  onClick={() => setSelectedPlayerId(null)}
                  className="w-full text-slate-500 hover:text-slate-900 font-semibold text-xs uppercase tracking-wider gap-2"
                >
                  <span>Close</span>
                  <KeyboardShortcutHint keys={SQUAD_SHORTCUTS.closeModal.keys} hideOnMobile />
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Main Pitch View */}
        <ErrorBoundary name="TeamBuilderFormation" fallbackTitle="Formation builder failed to render">
          <FormationBuilder />
        </ErrorBoundary>

        <ErrorBoundary name="TeamBuilderPitch" fallbackTitle="Pitch tactical view failed to render">
          <Pitch />
        </ErrorBoundary>

        {/* Dugout Substitute Bench */}
        <ErrorBoundary name="TeamBuilderBench" fallbackTitle="Substitute bench failed to render">
          <Bench />
        </ErrorBoundary>

        {/* Transfer & Player Picker Modal */}
        <PlayerPickerModal
          isOpen={activeModalState.isOpen}
          onClose={() =>
            setActiveModalState({
              isOpen: false,
              requiredPosition: null,
              replacingPlayer: null,
            })
          }
          requiredPosition={activeModalState.requiredPosition}
          currentSquadPlayerIds={players.map((p) => p.playerId)}
          clubCounts={clubCounts}
          remainingBudget={remainingBudgetTenths}
          replacingPlayer={activeModalState.replacingPlayer}
          onSelectPlayer={handleReplacePlayer}
        />
      </div>

      <DragOverlay dropAnimation={null}>
        {activeDragPlayer ? (
          <div className="scale-110 opacity-90 shadow-2xl drop-shadow-[0_0_15px_rgba(52,211,153,0.5)] cursor-grabbing z-50">
            <PlayerCard
              player={activeDragPlayer.player}
              positionSlot={activeDragPlayer.player.position}
              isStarter={activeDragPlayer.isStarter}
              isCaptain={activeDragPlayer.isCaptain}
              isViceCaptain={activeDragPlayer.isViceCaptain}
              isOverlay={true}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
