import type { EventEmitter } from "node:events";
import { prisma } from "../../config/db.js";
import { eventBus, type EventBus, type EventHandler } from "../events/eventBus.js";
import {
  PLAYER_INJURY_ALERT_EVENT,
  type PlayerInjuryAlertPayload,
} from "../events/domainEvents.js";
import { notificationService, NotificationService } from "./notificationService.js";
import { userNotificationHub, UserNotificationHub } from "./userNotificationHub.js";
import { fplTrackingDaemon, type InjuryUpdateEvent } from "../../workers/fplTrackingDaemon.js";

const ALERT_STATUSES = new Set(["i", "d", "s"]);
const STATUS_LABELS: Record<string, string> = {
  i: "injured",
  d: "doubtful",
  s: "suspended",
};

export interface InjuryAlertOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db?: any;
  notifications?: NotificationService;
  hub?: UserNotificationHub;
  emitter?: EventEmitter;
  bus?: EventBus;
  now?: () => Date;
  dedupeWindowMs?: number;
}

export interface InjuryAlertSummary {
  gameweekId: number | null;
  notifiedUsers: number;
  createdNotifications: number;
  websocketDeliveries: number;
  skippedDuplicates: number;
}

type AlertInput = Pick<
  PlayerInjuryAlertPayload,
  "playerId" | "fplId" | "playerName" | "oldStatus" | "newStatus" | "news" | "chanceOfPlayingNextRound"
> & { changedAt?: Date | string };

/**
 * Turns FPL injury/suspension status transitions into persisted notifications
 * and user-channel WebSocket broadcasts. The notification socket server
 * already subscribes to UserNotificationHub, so no separate transport is
 * needed here.
 */
export class InjuryAlertService {
  private readonly db: any;
  private readonly notifications: NotificationService;
  private readonly hub: UserNotificationHub;
  private readonly emitter: EventEmitter;
  private readonly bus: EventBus;
  private readonly now: () => Date;
  private readonly dedupeWindowMs: number;
  private readonly recentAlerts = new Map<string, number>();
  private started = false;
  private daemonListener?: (event: InjuryUpdateEvent) => void;
  private unsubscribeBus?: () => void;

  constructor(options: InjuryAlertOptions = {}) {
    this.db = options.db ?? prisma;
    this.notifications = options.notifications ?? notificationService;
    this.hub = options.hub ?? userNotificationHub;
    this.emitter = options.emitter ?? fplTrackingDaemon.events;
    this.bus = options.bus ?? eventBus;
    this.now = options.now ?? (() => new Date());
    this.dedupeWindowMs = options.dedupeWindowMs ?? 10 * 60 * 1000;
  }

  public start(): void {
    if (this.started) return;
    this.started = true;

    this.daemonListener = (event: InjuryUpdateEvent) => {
      void this.handleInjuryEvent({
        playerId: event.playerId,
        fplId: event.fplId,
        playerName: event.webName,
        oldStatus: "unknown",
        newStatus: event.status,
        news: event.news,
        chanceOfPlayingNextRound: event.chanceOfPlayingNextRound,
        changedAt: event.changedAt,
      });
    };
    this.emitter.on("player:injury_update", this.daemonListener);

    const busListener: EventHandler<PlayerInjuryAlertPayload> = async (payload) => {
      await this.handleInjuryEvent(payload);
    };
    this.unsubscribeBus = this.bus.subscribe(PLAYER_INJURY_ALERT_EVENT, busListener, {
      name: "injury-alert-websocket",
    });
  }

  public stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.daemonListener) this.emitter.off("player:injury_update", this.daemonListener);
    this.unsubscribeBus?.();
    this.daemonListener = undefined;
    this.unsubscribeBus = undefined;
  }

  public async handleInjuryEvent(input: AlertInput): Promise<InjuryAlertSummary> {
    const status = String(input.newStatus ?? "").toLowerCase();
    if (!ALERT_STATUSES.has(status) || !input.playerId) {
      return {
        gameweekId: null,
        notifiedUsers: 0,
        createdNotifications: 0,
        websocketDeliveries: 0,
        skippedDuplicates: 0,
      };
    }

    const gameweek = await this.db.gameweek.findFirst({
      where: { isFinished: false },
      orderBy: { deadline: "asc" },
      select: { id: true, name: true, deadline: true },
    });
    const gameweekId = gameweek?.id ?? null;

    const squadEntries = await this.db.squadPlayer.findMany({
      where: { playerId: input.playerId },
      include: {
        squad: {
          select: { id: true, userId: true, name: true },
        },
      },
    });

    const nowMs = this.now().getTime();
    for (const [key, expiresAt] of this.recentAlerts) {
      if (expiresAt <= nowMs) this.recentAlerts.delete(key);
    }

    const statusLabel = STATUS_LABELS[status] ?? "unavailable";
    const alertTitle = `${status === "s" ? "Suspension" : "Injury"} alert: ${input.playerName}`;
    const newsSuffix = input.news ? ` — ${input.news}` : "";
    const gameweekSuffix = gameweek?.name ? ` Review your ${gameweek.name} lineup.` : " Review your lineup.";
    const alertBody = `${input.playerName} is now ${statusLabel}${newsSuffix}.${gameweekSuffix}`;

    const notifiedUsers = new Set<string>();
    let createdNotifications = 0;
    let websocketDeliveries = 0;
    let skippedDuplicates = 0;

    for (const entry of squadEntries) {
      const squad = entry.squad;
      const userId = squad?.userId;
      if (!squad || !userId) continue;

      const dedupeKey = [
        userId,
        squad.id,
        input.playerId,
        status,
        input.news ?? "",
        input.chanceOfPlayingNextRound ?? "",
        gameweekId ?? "",
      ].join("|");
      if (this.recentAlerts.has(dedupeKey)) {
        skippedDuplicates++;
        continue;
      }
      this.recentAlerts.set(dedupeKey, nowMs + this.dedupeWindowMs);

      let notificationId: string | null = null;
      try {
        const created = await this.notifications.create({
          userId,
          type: PLAYER_INJURY_ALERT_EVENT,
          title: alertTitle,
          body: alertBody,
          link: `/team?squadId=${encodeURIComponent(squad.id)}`,
        });
        notificationId = created?.id ?? null;
        createdNotifications++;
      } catch (error) {
        console.warn(
          `[injury-alerts] Failed to persist notification for user ${userId}:`,
          (error as Error).message
        );
      }

      const published = this.hub.publish(userId, PLAYER_INJURY_ALERT_EVENT, {
        notificationId,
        playerId: input.playerId,
        fplId: input.fplId,
        playerName: input.playerName,
        status,
        statusLabel,
        news: input.news,
        chanceOfPlayingNextRound: input.chanceOfPlayingNextRound,
        gameweekId,
        gameweekName: gameweek?.name ?? null,
        deadline: gameweek?.deadline ? new Date(gameweek.deadline).toISOString() : null,
        squadId: squad.id,
        squadName: squad.name,
        isCaptain: Boolean(entry.isCaptain),
        isViceCaptain: Boolean(entry.isViceCaptain),
        isStarter: Boolean(entry.isStarter),
        changedAt: input.changedAt ? new Date(input.changedAt).toISOString() : this.now().toISOString(),
      });
      websocketDeliveries += published;
      notifiedUsers.add(userId);
    }

    return {
      gameweekId,
      notifiedUsers: notifiedUsers.size,
      createdNotifications,
      websocketDeliveries,
      skippedDuplicates,
    };
  }
}

export const injuryAlertService = new InjuryAlertService();
