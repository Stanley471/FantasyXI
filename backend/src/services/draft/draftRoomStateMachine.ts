/** Draft league room lifecycle for live snake drafts (#598), built on DraftRoomManager. */
import {
  DraftRoomManager,
  DraftService,
  LeaguePlayerOwnership,
  PlayerCandidate,
} from "./draftService.js";

export type RoomStatus = "LOBBY" | "IN_PROGRESS" | "PAUSED" | "COMPLETED" | "CANCELLED";

export class DraftRoomError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = "DraftRoomError";
  }
}

export const MAX_QUEUE_LENGTH = 50;

class QueueingManager extends DraftRoomManager {
  queues = new Map<string, number[]>();
  onAutoPickError?: (error: unknown) => void;
  private chain: Promise<unknown> = Promise.resolve();
  private autoPicking = false;

  // Serialise picks so a manual pick and the timer cannot both consume one turn
  override makePick(squadId: string, playerId: number): Promise<LeaguePlayerOwnership> {
    const next = this.chain.then(() => super.makePick(squadId, playerId));
    this.chain = next.catch(() => undefined);
    return next;
  }

  override async autoPickCurrentTurn(): Promise<LeaguePlayerOwnership> {
    const turn = this.getCurrentTurn();
    const queued = turn && this.queues.get(turn.squadId)?.find((id) => {
      const player = this.availablePlayers.find((p) => p.id === id);
      return player && !this.isTaken(id) && this.isPlayerEligibleForSquad(turn.squadId, player);
    });
    return turn && queued !== undefined ? this.makePick(turn.squadId, queued) : super.autoPickCurrentTurn();
  }

  override async tick(): Promise<void> {
    if (this.autoPicking) return;
    this.autoPicking = true;
    try {
      await super.tick();
    } catch (error) {
      this.onAutoPickError?.(error);
    } finally {
      this.autoPicking = false;
    }
  }

  isTaken(playerId: number): boolean {
    return this.picks.getPlayerOwner(this.leagueId, playerId) !== null;
  }

  picks!: DraftService;
}

export interface DraftRoomOptions {
  leagueId: string;
  participants: string[];
  availablePlayers: PlayerCandidate[];
  timePerPickSec?: number;
  rounds?: number;
  onEvent?: (event: Record<string, unknown>) => void;
}

export class DraftRoom {
  status: RoomStatus = "LOBBY";
  private manager: QueueingManager;
  private listeners = new Set<(event: Record<string, unknown>) => void>();

  constructor(options: DraftRoomOptions) {
    const { participants, availablePlayers, timePerPickSec = 60, rounds = 15 } = options;
    if (participants.length < 2 || new Set(participants).size !== participants.length) {
      throw new DraftRoomError("A draft needs at least two distinct managers", "invalid_participants");
    }
    if (!Number.isInteger(timePerPickSec) || timePerPickSec < 10 || timePerPickSec > 600) {
      throw new DraftRoomError("Pick timer must be 10-600 seconds", "invalid_timer");
    }
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 15) {
      throw new DraftRoomError("Rounds must be 1-15", "invalid_rounds");
    }
    if (availablePlayers.length < participants.length * rounds) {
      throw new DraftRoomError("Not enough players for this draft", "pool_too_small");
    }
    if (options.onEvent) this.listeners.add(options.onEvent);
    const picks = new DraftService();
    this.manager = new QueueingManager({
      leagueId: options.leagueId,
      participants,
      availablePlayers,
      timePerPickSec,
      rounds,
      draftService: picks,
      broadcastCallback: (event) => {
        if (event.type === "DRAFT_COMPLETED") this.status = "COMPLETED";
        this.emit(event);
      },
    });
    this.manager.picks = picks;
    this.manager.onAutoPickError = () => {
      this.pause();
      this.emit({ type: "DRAFT_ERROR", message: "Auto-pick failed; draft paused" });
    };
  }

  subscribe(listener: (event: Record<string, unknown>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: Record<string, unknown>): void {
    for (const listener of this.listeners) listener(event);
  }

  private require(...allowed: RoomStatus[]): void {
    if (!allowed.includes(this.status)) {
      throw new DraftRoomError(`Not allowed while the room is ${this.status}`, "invalid_state");
    }
  }

  private transition(status: RoomStatus): void {
    this.status = status;
    this.emit({ type: "DRAFT_STATUS", status });
  }

  start(): void {
    this.require("LOBBY");
    this.manager.start();
    this.transition("IN_PROGRESS");
  }

  pause(): void {
    this.require("IN_PROGRESS");
    this.manager.stop();
    this.transition("PAUSED");
  }

  resume(): void {
    this.require("PAUSED");
    this.manager.startTimer();
    this.transition("IN_PROGRESS");
  }

  cancel(): void {
    this.require("LOBBY", "IN_PROGRESS", "PAUSED");
    this.manager.stop();
    this.transition("CANCELLED");
  }

  async pick(managerId: string, playerId: number): Promise<LeaguePlayerOwnership> {
    this.require("IN_PROGRESS");
    return this.manager.makePick(managerId, playerId);
  }

  /** Advance the clock one second (the internal interval calls the same method) */
  tick(): Promise<void> {
    return this.status === "IN_PROGRESS" ? this.manager.tick() : Promise.resolve();
  }

  setQueue(managerId: string, playerIds: unknown): void {
    if (!this.manager.participants.includes(managerId)) {
      throw new DraftRoomError("You are not in this draft", "forbidden");
    }
    if (!Array.isArray(playerIds) || playerIds.length > MAX_QUEUE_LENGTH || !playerIds.every(Number.isInteger)) {
      throw new DraftRoomError(`Queue must be up to ${MAX_QUEUE_LENGTH} player ids`, "invalid_queue");
    }
    this.manager.queues.set(managerId, [...new Set(playerIds as number[])]);
  }

  /** Room state as seen by one manager (their own queue only) */
  snapshot(managerId: string) {
    const m = this.manager;
    const done = this.status === "COMPLETED" || this.status === "CANCELLED";
    return {
      status: this.status,
      participants: m.participants,
      remainingSeconds: m.remainingSeconds,
      currentTurn: done ? null : m.getCurrentTurn(),
      picks: m.picks.getLeagueOwnerships(m.leagueId).map((p) => ({
        managerId: p.squadId,
        playerId: p.playerId,
        pickNumber: p.pickNumber,
      })),
      players: m.availablePlayers,
      queue: m.queues.get(managerId) ?? [],
    };
  }
}
