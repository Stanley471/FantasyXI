import type { PrismaClient } from "@prisma/client";
import { prisma } from "../../config/db.js";
import { MembershipStatus } from "../../types/index.js";

/**
 * League Chat Service.
 *
 * Persists league chat messages and fans them out to live subscribers
 * (WebSocket connections) through the ChatHub. Only the league creator and
 * members whose membership is pending or active may read or post.
 *
 * Laravel equivalent: a ChatService plus a broadcast event (like
 * `broadcast(new MessagePosted($message))->toOthers()` over a private channel).
 */

export const MAX_MESSAGE_LENGTH = 500;
export const DEFAULT_HISTORY_LIMIT = 50;
export const MAX_HISTORY_LIMIT = 100;

/** Messages allowed per user per league within the rate-limit window */
export const RATE_LIMIT_MESSAGES = 5;
export const RATE_LIMIT_WINDOW_MS = 10_000;

const CHAT_MEMBERSHIP_STATUSES: MembershipStatus[] = [MembershipStatus.PENDING, MembershipStatus.ACTIVE];

export const REACTION_EMOJIS = ["⚽", "🔥", "👏", "😂", "😮", "😢"];
export const MAX_PINNED_MESSAGES = 3;

export interface ChatMessageDto {
  mentions?: string[];
  reactions?: Array<{ emoji: string; userIds: string[] }>;
  pinnedAt?: string;
  /** Set on live updates to an existing message (reaction or pin change) */
  updated?: boolean;
  id: string;
  leagueId: string;
  userId: string;
  username: string;
  body: string;
  createdAt: string;
}

export interface ChatHistoryPage {
  messages: ChatMessageDto[];
  /** True when older messages exist before the first message returned */
  hasMore: boolean;
  pinned: ChatMessageDto[];
}

export class ChatValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatValidationError";
  }
}

export class ChatForbiddenError extends Error {
  constructor(message = "Only league members can use this chat") {
    super(message);
    this.name = "ChatForbiddenError";
  }
}

export class ChatNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatNotFoundError";
  }
}

export class ChatRateLimitError extends Error {
  constructor(public readonly retryAfterMs: number) {
    super("You are sending messages too quickly. Please wait a moment.");
    this.name = "ChatRateLimitError";
  }
}

/**
 * Normalises a message body: strips control characters (keeping newlines),
 * collapses runs of blank lines, trims, and enforces 1..MAX_MESSAGE_LENGTH characters.
 */
export function sanitizeMessageBody(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ChatValidationError("Message must be text");
  }
  const body = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (body.length === 0) {
    throw new ChatValidationError("Message cannot be empty");
  }
  if ([...body].length > MAX_MESSAGE_LENGTH) {
    throw new ChatValidationError(`Message cannot be longer than ${MAX_MESSAGE_LENGTH} characters`);
  }
  return body;
}

/**
 * Sliding-window rate limiter keyed by user and league (in memory, per instance).
 */
export class ChatRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit = RATE_LIMIT_MESSAGES,
    private readonly windowMs = RATE_LIMIT_WINDOW_MS,
    private readonly now: () => number = Date.now
  ) {}

  /** Records an attempt; returns 0 when allowed, otherwise the milliseconds to wait. */
  public consume(key: string): number {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);

    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return this.windowMs - (now - recent[0]);
    }

    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(now);
    return 0;
  }

  private prune(now: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(key);
    }
  }
}

type ChatListener = (message: ChatMessageDto) => void;

export interface ChatPubSubAdapter {
  publish(message: ChatMessageDto): Promise<void> | void;
  subscribeLeague(leagueId: string): Promise<void> | void;
  unsubscribeLeague(leagueId: string): Promise<void> | void;
  close?(): Promise<void> | void;
}

/**
 * In-process publish/subscribe hub for league chat rooms.
 *
 * Every API instance delivers messages to the sockets connected to it. Running
 * several instances behind a load balancer requires sticky sessions or a shared
 * pub/sub (e.g. Redis) in front of `publish`.
 */
export class ChatHub {
  private readonly rooms = new Map<string, Set<ChatListener>>();
  private adapter: ChatPubSubAdapter | null = null;

  public setAdapter(adapter: ChatPubSubAdapter | null): void {
    this.adapter = adapter;
  }

  public getAdapter(): ChatPubSubAdapter | null {
    return this.adapter;
  }

  public subscribe(leagueId: string, listener: ChatListener): () => void {
    const isFirst = !this.rooms.has(leagueId) || this.rooms.get(leagueId)!.size === 0;
    const room = this.rooms.get(leagueId) ?? new Set<ChatListener>();
    room.add(listener);
    this.rooms.set(leagueId, room);

    if (isFirst && this.adapter) {
      void Promise.resolve(this.adapter.subscribeLeague(leagueId)).catch((err) => {
        console.warn(`[chat] Failed to subscribe adapter for league ${leagueId}:`, err);
      });
    }

    return () => {
      room.delete(listener);
      if (room.size === 0) {
        this.rooms.delete(leagueId);
        if (this.adapter) {
          void Promise.resolve(this.adapter.unsubscribeLeague(leagueId)).catch((err) => {
            console.warn(`[chat] Failed to unsubscribe adapter for league ${leagueId}:`, err);
          });
        }
      }
    };
  }

  /** Delivers directly to all local listeners in this process */
  public broadcastLocal(message: ChatMessageDto): void {
    for (const listener of this.rooms.get(message.leagueId) ?? []) {
      try {
        listener(message);
      } catch (error) {
        console.error("[chat] Listener failed:", error);
      }
    }
  }

  public publish(message: ChatMessageDto): void {
    this.broadcastLocal(message);

    if (this.adapter) {
      void Promise.resolve(this.adapter.publish(message)).catch((err) => {
        console.warn(`[chat] Adapter publish failed for league ${message.leagueId}:`, err);
      });
    }
  }

  public subscriberCount(leagueId: string): number {
    return this.rooms.get(leagueId)?.size ?? 0;
  }
}

export function extractMentions(body: string): string[] {
  return [...new Set([...body.matchAll(/(?:^|[^\w@])@([\w.-]{1,50})/g)].map((m) => m[1].replace(/[.-]+$/, "").toLowerCase()))];
}

function toDto(row: {
  mentions?: string[];
  pinnedAt?: Date | null;
  reactions?: Array<{ emoji: string; userId: string }>;
  id: string;
  leagueId: string;
  userId: string;
  body: string;
  createdAt: Date;
  user: { username: string };
}): ChatMessageDto {
  return {
    id: row.id,
    leagueId: row.leagueId,
    userId: row.userId,
    username: row.user.username,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    ...(row.mentions?.length ? { mentions: row.mentions } : {}),
    ...(row.pinnedAt ? { pinnedAt: row.pinnedAt.toISOString() } : {}),
    ...(row.reactions?.length
      ? {
          reactions: REACTION_EMOJIS.map((emoji) => ({
            emoji,
            userIds: row.reactions!.filter((r) => r.emoji === emoji).map((r) => r.userId),
          })).filter((r) => r.userIds.length > 0),
        }
      : {}),
  };
}

export class ChatService {
  constructor(
    private readonly db: PrismaClient = prisma,
    public readonly hub: ChatHub = new ChatHub(),
    private readonly limiter: ChatRateLimiter = new ChatRateLimiter(),
    private readonly reactionLimiter: ChatRateLimiter = new ChatRateLimiter(20)
  ) {}

  /** Throws unless the user is the league creator or a pending/active member. */
  public async assertCanAccess(leagueId: string, userId: string): Promise<void> {
    const league = await this.db.league.findUnique({
      where: { id: leagueId },
      select: { creatorId: true },
    });
    if (!league) {
      throw new ChatNotFoundError("League not found");
    }
    if (league.creatorId === userId) return;

    const member = await this.db.leagueMember.findUnique({
      where: { leagueId_userId: { leagueId, userId } },
      select: { status: true },
    });
    if (!member || !CHAT_MEMBERSHIP_STATUSES.includes(member.status as MembershipStatus)) {
      throw new ChatForbiddenError();
    }
  }

  /**
   * A page of history in chronological order. `before` is the id of the oldest
   * message the client already has; omit it for the latest messages.
   */
  public async getHistory(
    leagueId: string,
    userId: string,
    options: { before?: string; limit?: number } = {}
  ): Promise<ChatHistoryPage> {
    await this.assertCanAccess(leagueId, userId);
    const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_HISTORY_LIMIT), MAX_HISTORY_LIMIT);

    let cursorFilter = {};
    if (options.before) {
      const cursor = await this.db.leagueChatMessage.findFirst({
        where: { id: options.before, leagueId },
        select: { id: true, createdAt: true },
      });
      if (!cursor) {
        throw new ChatValidationError("Unknown message cursor");
      }
      cursorFilter = {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      };
    }

    const rows = await this.db.leagueChatMessage.findMany({
      where: { leagueId, ...cursorFilter },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      include: { user: { select: { username: true } }, reactions: true },
    });
    const pinnedRows = await this.db.leagueChatMessage.findMany({
      where: { leagueId, pinnedAt: { not: null } },
      orderBy: [{ pinnedAt: "desc" }],
      take: MAX_PINNED_MESSAGES,
      include: { user: { select: { username: true } }, reactions: true },
    });

    const hasMore = rows.length > limit;
    return {
      messages: rows.slice(0, limit).reverse().map(toDto),
      hasMore,
      pinned: pinnedRows.filter((r) => r.pinnedAt).map(toDto),
    };
  }

  /** Validates, rate limits, persists and broadcasts a message. */
  public async postMessage(leagueId: string, userId: string, rawBody: unknown): Promise<ChatMessageDto> {
    const body = sanitizeMessageBody(rawBody);
    await this.assertCanAccess(leagueId, userId);

    const retryAfterMs = this.limiter.consume(`${userId}:${leagueId}`);
    if (retryAfterMs > 0) {
      throw new ChatRateLimitError(retryAfterMs);
    }

    // Only people in this league can be mentioned
    const wanted = extractMentions(body);
    const mentions = wanted.length
      ? (
          await this.db.leagueMember.findMany({
            where: { leagueId, status: { in: CHAT_MEMBERSHIP_STATUSES } },
            select: { user: { select: { username: true } } },
          })
        )
          .map((m) => m.user.username)
          .filter((name) => wanted.includes(name.toLowerCase()))
      : [];

    const row = await this.db.leagueChatMessage.create({
      data: { leagueId, userId, body, ...(mentions.length ? { mentions } : {}) },
      include: { user: { select: { username: true } } },
    });

    const message = toDto(row);
    this.hub.publish(message);
    return message;
  }

  /** Adds the user's reaction, or removes it if already present. */
  public async toggleReaction(leagueId: string, userId: string, messageId: unknown, emoji: unknown): Promise<ChatMessageDto> {
    if (typeof emoji !== "string" || !REACTION_EMOJIS.includes(emoji)) {
      throw new ChatValidationError("Unsupported reaction");
    }
    await this.assertCanAccess(leagueId, userId);
    const retryAfterMs = this.reactionLimiter.consume(`${userId}:${leagueId}`);
    if (retryAfterMs > 0) throw new ChatRateLimitError(retryAfterMs);
    const id = await this.requireMessage(leagueId, messageId);

    const key = { messageId: id, userId, emoji };
    const removed = await this.db.leagueChatReaction.deleteMany({ where: key });
    if (removed.count === 0) {
      await this.db.leagueChatReaction.createMany({ data: [key], skipDuplicates: true });
    }
    return this.publishUpdate(id);
  }

  /** Pins or unpins an announcement (league creator only). */
  public async setPinned(leagueId: string, userId: string, messageId: unknown, pinned: unknown): Promise<ChatMessageDto> {
    if (typeof pinned !== "boolean") throw new ChatValidationError("pinned must be true or false");
    const league = await this.db.league.findUnique({ where: { id: leagueId }, select: { creatorId: true } });
    if (!league) throw new ChatNotFoundError("League not found");
    if (league.creatorId !== userId) throw new ChatForbiddenError("Only the commissioner can pin messages");
    const id = await this.requireMessage(leagueId, messageId);

    if (pinned) {
      const others = await this.db.leagueChatMessage.count({
        where: { leagueId, pinnedAt: { not: null }, id: { not: id } },
      });
      if (others >= MAX_PINNED_MESSAGES) {
        throw new ChatValidationError(`Only ${MAX_PINNED_MESSAGES} messages can be pinned`);
      }
    }
    await this.db.leagueChatMessage.update({ where: { id }, data: { pinnedAt: pinned ? new Date() : null } });
    return this.publishUpdate(id);
  }

  private async requireMessage(leagueId: string, messageId: unknown): Promise<string> {
    const row =
      typeof messageId === "string"
        ? await this.db.leagueChatMessage.findFirst({ where: { id: messageId, leagueId }, select: { id: true } })
        : null;
    if (!row) throw new ChatValidationError("Message not found");
    return row.id;
  }

  private async publishUpdate(id: string): Promise<ChatMessageDto> {
    const row = await this.db.leagueChatMessage.findUniqueOrThrow({
      where: { id },
      include: { user: { select: { username: true } }, reactions: true },
    });
    const message = { ...toDto(row), updated: true };
    this.hub.publish(message);
    return message;
  }
}

export const chatService = new ChatService();

export async function initRedisChat(service: ChatService = chatService): Promise<any> {
  const { StreamChatAdapter } = await import("./streamChatAdapter.js");
  const { getRedisConfig } = await import("../../config/redis.js");
  const config = getRedisConfig();
  if (config.enabled) {
    const adapter = new StreamChatAdapter(service.hub);
    service.hub.setAdapter(adapter);
    return adapter;
  }
  return null;
}
