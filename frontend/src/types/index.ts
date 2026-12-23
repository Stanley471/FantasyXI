/**
 * Shared TypeScript types for the FantasyXI frontend.
 *
 * These describe the shape of data coming back from the backend API.
 * They mirror the backend Prisma models but only include fields the
 * frontend actually needs (no password hashes, etc.).
 *
 * Laravel equivalent: Think of these like API Resources — they define
 * what the JSON response looks like, not what the database stores.
 */

// ============================================================
// Enums — must match backend exactly
// ============================================================

export enum Position {
  GKP = "GKP",
  DEF = "DEF",
  MID = "MID",
  FWD = "FWD",
}

export enum LeagueStatus {
  UPCOMING = "UPCOMING",
  ACTIVE = "ACTIVE",
  COMPLETED = "COMPLETED",
  CANCELLED = "CANCELLED",
}

export enum MembershipStatus {
  PENDING = "PENDING",
  ACTIVE = "ACTIVE",
  CANCELLED = "CANCELLED",
  REFUNDED = "REFUNDED",
}

export enum ScoringType {
  CLASSIC = "CLASSIC",
  HEAD_TO_HEAD = "HEAD_TO_HEAD",
}

export enum TransactionType {
  DEPOSIT = "DEPOSIT",
  WITHDRAWAL = "WITHDRAWAL",
  ENTRY_FEE = "ENTRY_FEE",
  PRIZE = "PRIZE",
}

export enum TransactionStatus {
  PENDING = "PENDING",
  CONFIRMED = "CONFIRMED",
  FAILED = "FAILED",
}

export enum ChipType {
  TRIPLE_CAPTAIN = "TRIPLE_CAPTAIN",
  BENCH_BOOST = "BENCH_BOOST",
  FREE_HIT = "FREE_HIT",
  WILDCARD = "WILDCARD",
  MYSTERY_CHIP = "MYSTERY_CHIP",
  LIMITLESS_WILDCARD = "LIMITLESS_WILDCARD",
}

export enum ChipPreset {
  STANDARD = "STANDARD",
  MYSTERY = "MYSTERY",
  LIMITLESS = "LIMITLESS",
  CUSTOM = "CUSTOM",
}

export enum LeagueFormat {
  CLASSIC = "CLASSIC",
  DRAFT = "DRAFT",
}

// ============================================================
// API response types
// ============================================================

export interface User {
  id: string;
  email: string;
  username: string;
  name?: string | null;
  role?: "USER" | "MODERATOR" | "ADMIN";
  /** True when the manager hides behind a "Manager #XXXX" alias in public standings (issue #511). */
  isAnonymous?: boolean;
  /** Deterministic public alias shown when isAnonymous is true. */
  anonymousAlias?: string;
  /** Sign-in methods linked to the account; the same user whichever one is used */
  authProviders?: {
    password: boolean;
    google: boolean;
  };
  createdAt: string;
  updatedAt?: string;
}

export interface Team {
  id: number;
  fplId: number;
  name: string;
  shortName: string;
  logoUrl: string | null;
  strength?: number | null;
  strengthOverallHome?: number | null;
  strengthOverallAway?: number | null;
}

export interface Player {
  id: number;
  fplId: number;
  firstName: string;
  lastName: string;
  displayName: string;
  position: Position;
  teamId: number;
  team?: Team;
  price: number;
  priceDelta?: number;
  priceChangedAt?: string | null;
  totalPoints: number;
  minutesPlayed: number;
  goalsScored: number;
  assists: number;
  cleanSheets: number;
  form?: number | null;
  status?: string | null;
  news?: string | null;
  chanceOfPlayingNextRound?: number | null;
  selectedByPercent?: number | null;
  photoUrl: string | null;
  isAvailable: boolean;
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  isRead: boolean;
  createdAt: string;
  readAt?: string | null;
}

export interface Fixture {
  id: number;
  fplId: number;
  gameweekId: number | null;
  gameweek?: Gameweek;
  homeTeamId: number;
  homeTeam?: Team;
  awayTeamId: number;
  awayTeam?: Team;
  kickoffTime: string | null;
  started: boolean;
  finished: boolean;
  homeScore: number | null;
  awayScore: number | null;
  minutes: number;
}

export interface Gameweek {
  id: number;
  fplId: number;
  name: string;
  deadline: string;
  isCurrent: boolean;
  isFinished: boolean;
  season: string;
}

export interface GameweekHistoryEntry {
  id: number;
  points: number;
  benchPoints: number;
  captainPoints: number;
  transferCost: number;
  gameweek: Gameweek;
  squad: Squad;
}

export interface PlayerGameweekStats {
  id: number;
  playerId: number;
  gameweekId: number;
  minutes: number;
  goals: number;
  assists: number;
  cleanSheet: boolean;
  yellowCards: number;
  redCards: number;
  saves: number;
  bonus: number;
  totalPoints: number;
}

export interface Squad {
  id: string;
  userId: string;
  name: string;
  budgetRemaining: number;
  totalPoints: number;
  players?: SquadPlayer[];
  chipUsages?: SquadChipUsage[];
  createdAt: string;
  updatedAt?: string;
}

export interface SquadPlayer {
  id: number;
  squadId: string;
  playerId: number;
  player?: Player;
  isCaptain: boolean;
  isViceCaptain: boolean;
  isStarter: boolean;
  positionOrder: number;
  purchasePrice: number;
}

export interface SquadChipUsage {
  id: number;
  squadId: string;
  gameweekId: number;
  chipType: ChipType;
  season: string;
  usedAt: string;
  revertedAt?: string | null;
  cancelledAt?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface TeamRatingCategory {
  key: string;
  label: string;
  score: number;
  weight: number;
  insight: string;
}

export interface TeamRatingResult {
  squadId: string;
  gameweekId: number | null;
  overall: number;
  overallScore: number;
  grade: "A+" | "A" | "B+" | "B" | "C+" | "C" | "D" | "F";
  summary: string;
  breakdown: {
    goalkeeper: TeamRatingCategory;
    defence: TeamRatingCategory;
    midfield: TeamRatingCategory;
    attack: TeamRatingCategory;
    bench: TeamRatingCategory;
    fixtures: TeamRatingCategory;
    captaincy: TeamRatingCategory;
    value: TeamRatingCategory;
  };
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
  confidence: number;
  squadSize: number;
  totalValue: number;
  averageFixtureDifficulty: number | null;
  captainId: number | null;
  viceCaptainId: number | null;
}

export interface DoubleGameweekCaptainCandidate {
  playerId: number;
  displayName: string;
  position: Position;
  teamShortName: string;
  fixturesCount: number;
  fixtureSummary: string[];
  projectedPoints: number;
  isDoubleGameweek: boolean;
  score: number;
  reasons: string[];
}

export interface DoubleGameweekChipOption {
  chipType: ChipType;
  label: string;
  projectedGain: number;
  confidence: number;
  available: boolean;
  reasons: string[];
}

export interface DoubleGameweekAdvisorResult {
  squadId: string;
  gameweekId: number;
  gameweekName: string;
  hasDoubleGameweek: boolean;
  doubleGameweekTeams: Array<{
    teamId: number;
    teamShortName: string;
    fixtureCount: number;
    opponentShortNames: string[];
    averageFdr: number;
  }>;
  captainRecommendation: DoubleGameweekCaptainCandidate | null;
  viceCaptainRecommendation: DoubleGameweekCaptainCandidate | null;
  captainCandidates: DoubleGameweekCaptainCandidate[];
  chipRecommendation: {
    chipType: ChipType | null;
    label: string;
    projectedGain: number;
    confidence: number;
    reasons: string[];
    alternatives: DoubleGameweekChipOption[];
  };
  confidence: number;
  warnings: string[];
  generatedAt: string;
}

export interface League {
  id: string;
  name: string;
  description: string | null;
  creatorId: string;
  /** Hidden (null) for private leagues unless the viewer is the creator */
  inviteCode: string | null;
  /** Private leagues are invitation-only and hidden from public search */
  isPrivate: boolean;
  /** Optional private-league override for squad cost in £m */
  squadBudget?: number | null;
  /** Optional private-league override for maximum players from one club */
  maxPlayersPerClub?: number | null;
  maxMembers: number;
  minMembers: number;
  currentMembers: number;
  entryFee: number;
  prizePool: number;
  status: LeagueStatus;
  scoringType: ScoringType;
  startGameweekId: number;
  endGameweekId: number;
  createdAt: string;
  updatedAt: string;
}

export type LeagueSortField = "newest" | "entryFee" | "size" | "prizePool" | "members";

export interface LeagueSearchMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type LeagueInvitationState = "ACTIVE" | "USED" | "REVOKED" | "EXPIRED";

export interface LeagueInvitation {
  id: string;
  expiresAt: string;
  maxUses: number;
  usesCount: number;
  usedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  usedBy: { id: string; username: string } | null;
  state: LeagueInvitationState;
}

/** Returned once when an invitation is created; the token is never shown again */
export interface CreatedLeagueInvitation {
  id: string;
  leagueId: string;
  token: string;
  expiresAt: string;
  maxUses: number;
  usesCount: number;
  createdAt: string;
}

export interface LeagueInvitationPreview {
  league: Pick<
    League,
    "id" | "name" | "description" | "entryFee" | "prizePool" | "maxMembers" | "currentMembers" | "status" | "scoringType"
  > & {
    creator: { id: string; username: string };
    startGameweek: { id: number; name: string; deadline: string };
    endGameweek: { id: number; name: string };
  };
  expiresAt: string;
}

export interface LeagueMember {
  id: string;
  leagueId: string;
  userId: string;
  user?: User;
  squadId: string;
  squad?: Squad;
  status: MembershipStatus;
  hasPaid: boolean;
  rank: number | null;
  totalPoints: number;
  joinedAt: string;
}

export interface LeagueStandingsEntry {
  rank: number;
  rankChange?: number | null;
  userId: string;
  username: string;
  squadId: string;
  squadName: string;
  membershipStatus: MembershipStatus;
  totalPoints: number;
  bestGameweekPoints: number;
  gameweekScores: Array<{
    gameweekId: number;
    gameweekName: string;
    points: number;
  }>;
  joinedAt: string;
  /** Which official rule (if any) broke a tie on totalPoints with another squad. */
  tieBreak?: "transfers" | "goalsScored" | "goalsConceded" | null;
}

export type LeagueFormTableWindow = 3 | 5 | 10;

export interface LeagueFormTableEntry {
  rank: number;
  previousRank: number | null;
  /** Positive means the manager moved up in the rolling form table. */
  rankDelta: number;
  userId: string;
  username: string;
  squadId: string;
  squadName: string;
  membershipStatus: MembershipStatus;
  formPoints: number;
  averagePoints: number;
  bestGameweekPoints: number;
  gameweekScores: Array<{
    gameweekId: number;
    gameweekName: string;
    points: number;
  }>;
  pointsHistory: number[];
  rankHistory: number[];
  joinedAt: string;
  tieBreak?: "transfers" | "goalsScored" | "goalsConceded" | null;
}

export interface LeagueFormTableResponse {
  league: {
    id: string;
    name: string;
    status: LeagueStatus;
    startGameweek: { id: number; name: string };
    endGameweek: { id: number; name: string };
  };
  window: LeagueFormTableWindow;
  gameweeks: Array<{ id: number; name: string }>;
  entries: LeagueFormTableEntry[];
}

// ============================================================
// League Chat (REST history + WebSocket /api/v1/leagues/:id/chat/ws)
// ============================================================

export interface ChatMessage {
  id: string;
  leagueId: string;
  userId: string;
  username: string;
  body: string;
  createdAt: string;
  mentions?: string[];
  reactions?: Array<{ emoji: string; userIds: string[] }>;
  pinnedAt?: string;
  /** Set on live updates to an existing message */
  updated?: boolean;
}

/** A message in the UI, including the sender's own messages that are still in flight */
export interface ChatEntry extends ChatMessage {
  /** Correlates an optimistic message with the server's acknowledgement */
  clientId?: string;
  status?: "sending" | "failed";
  error?: string;
  /** Transport used for the latest send attempt */
  via?: "socket" | "http";
  /** The socket dropped before an ack arrived, so the server may still have saved it */
  lostInFlight?: boolean;
}

export type ChatConnectionState = "connecting" | "open" | "reconnecting" | "unavailable";

// Historical Performance Analytics (GET /api/v1/analytics/me/performance)
// ============================================================

export interface GameweekPerformance {
  gameweekId: number;
  gameweekFplId: number;
  gameweekName: string;
  deadline: string;
  points: number;
  rank: number | null;
  benchPoints: number;
  captainPoints: number;
  transferCost: number;
  transferCount: number;
  cumulativePoints: number;
  rollingAverage: number;
  /** Mean score of every squad on the platform that gameweek */
  averagePoints: number | null;
  cumulativeAveragePoints: number | null;
  highestPoints: number | null;
  differenceVsAverage: number | null;
  chip: ChipType | null;
}

export interface GameweekHighlight {
  gameweekId: number;
  gameweekName: string;
  points: number;
}

export interface PerformanceSummary {
  gameweeksPlayed: number;
  totalPoints: number;
  averagePoints: number;
  medianPoints: number;
  standardDeviation: number;
  bestGameweek: GameweekHighlight | null;
  worstGameweek: GameweekHighlight | null;
  recentForm: number;
  gameweeksAboveAverage: number;
  totalBenchPoints: number;
  totalCaptainPoints: number;
  totalTransferCost: number;
  captainShare: number;
}

export interface PerformanceAnalytics {
  squads: Array<{ id: string; name: string }>;
  squadId: string | null;
  summary: PerformanceSummary;
  history: GameweekPerformance[];
  chips: Array<{ chipType: ChipType; gameweekId: number; gameweekName: string }>;
}

// ============================================================
// Global Leaderboard (GET /api/v1/leaderboard)
// ============================================================

export type LeaderboardMode = "overall" | "gameweek";

export interface LeaderboardEntry {
  /** Competition rank: equal points share a rank (1, 2, 2, 4) */
  rank: number;
  squadId: string;
  squadName: string;
  userId: string;
  username: string;
  points: number;
  isCurrentUser: boolean;
}

export interface LeaderboardData {
  mode: LeaderboardMode;
  gameweek: { id: number; name: string } | null;
  entries: LeaderboardEntry[];
  /** The signed-in viewer's best squad and the unfiltered page it appears on */
  viewer: { rank: number; page: number; squadId: string; points: number } | null;
}

// ============================================================
// Live Matchday Feed (GET /api/v1/leagues/:id/live, Server-Sent Events)
// ============================================================

export interface LivePlayerPoints {
  playerId: number;
  name: string;
  teamShortName: string;
  position: Position;
  isStarter: boolean;
  isCaptain: boolean;
  isViceCaptain: boolean;
  positionOrder: number;
  minutesPlayed: number;
  rawPoints: number;
  multiplier: number;
  effectivePoints: number;
  subbedIn: boolean;
  subbedOut: boolean;
}

export interface LiveStandingsEntry {
  rank: number;
  userId: string;
  username: string;
  squadId: string;
  squadName: string;
  membershipStatus: MembershipStatus;
  totalPoints: number;
  livePoints: number;
  lineup: LivePlayerPoints[];
}

export interface LiveFixture {
  id: number;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  minutes: number;
  started: boolean;
  finished: boolean;
  kickoffTime: string | null;
}

export interface LivePlayerEvent {
  playerId: number;
  playerName: string;
  teamShortName: string;
  goals: number;
  assists: number;
  yellowCards: number;
  redCards: number;
  saves: number;
  bonus: number;
  bps: number;
  provisionalBonus: number;
  totalPoints: number;
}

export interface LiveSnapshot {
  leagueId: string;
  gameweek: { id: number; name: string } | null;
  fixtures: LiveFixture[];
  events: LivePlayerEvent[];
  standings: LiveStandingsEntry[];
  generatedAt: string;
}

export interface PrizeDistribution {
  participantCount: number;
  entryFee: number;
  grossTotal: number;
  platformFee: number;
  prizePool: number;
  prizes: {
    first: number;
    second: number;
    third: number;
  };
}

export interface Transaction {
  id: string;
  userId: string;
  leagueId: string | null;
  type: TransactionType;
  amount: number;
  stellarTxHash: string | null;
  status: TransactionStatus;
  createdAt: string;
}

export type Sep24TransactionKind = "deposit" | "withdraw";

export interface Sep24AssetInfo {
  code: string;
  issuer: string;
  enabled: boolean;
  authenticationRequired: boolean;
  minAmount: number | null;
  maxAmount: number | null;
  feeFixed: number | null;
  feePercent: number | null;
  fields: Record<string, unknown>;
}

export interface Sep24Info {
  anchorUrl: string;
  homeDomain: string | null;
  assetCode: string;
  assetIssuer: string;
  deposit: Sep24AssetInfo | null;
  withdraw: Sep24AssetInfo | null;
  pollIntervalMs: number;
}

export interface Sep24Session {
  id: string;
  anchorTransactionId: string;
  kind: Sep24TransactionKind;
  assetCode: string;
  assetIssuer: string;
  amount: string;
  account: string;
  interactiveUrl: string;
  moreInfoUrl: string | null;
  status: string;
  stellarTransactionId: string | null;
  externalTransactionId: string | null;
  message: string | null;
  lastPolledAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

// ============================================================
// API wrapper types
// ============================================================

export interface ApiSuccessResponse<T = unknown> {
  success: true;
  data: T;
  message?: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  errors?: Record<string, string[]>;
}

export interface AuthResponse {
  success: true;
  token: string;
  user: User;
}

// ============================================================
// Squad composition constants (mirrors backend)
// ============================================================

/** Mirrors MAX_SQUAD_NAME_LENGTH in backend/src/services/squad/squadValidator.ts */
export const SQUAD_NAME_MAX_LENGTH = 30;

export const SQUAD_RULES = {
  TOTAL_PLAYERS: 15,
  STARTERS: 11,
  BENCH: 4,
  POSITION_COUNTS: {
    [Position.GKP]: 2,
    [Position.DEF]: 5,
    [Position.MID]: 5,
    [Position.FWD]: 3,
  } as const,
  MIN_STARTERS: {
    [Position.GKP]: 1,
    [Position.DEF]: 3,
    [Position.MID]: 2,
    [Position.FWD]: 1,
  } as const,
  MAX_PER_TEAM: 3,
  STARTING_BUDGET: 100.0,
} as const;

// ============================================================
// Live Match Event Timeline Types
// ============================================================

export type MatchEventType =
  | "GOAL"
  | "ASSIST"
  | "YELLOW_CARD"
  | "RED_CARD"
  | "SAVE"
  | "BONUS"
  | "PENALTY_SAVED"
  | "OWN_GOAL";

export interface TimelineEvent {
  id: string;
  fixtureId: number;
  fixtureName: string;
  gameweekId: number;
  playerId: number;
  fplId: number;
  playerName: string;
  teamShortName: string;
  teamId: number;
  type: MatchEventType;
  minute: number;
  detail: string;
  pointsAwarded: number;
  timestamp: string;
}

export interface FixtureTimelineSummary {
  id: number;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  minutes: number;
  started: boolean;
  finished: boolean;
  kickoffTime: string | null;
  events: TimelineEvent[];
}

export interface GameweekTimeline {
  gameweek: {
    id: number;
    name: string;
    isCurrent: boolean;
    isFinished: boolean;
  } | null;
  fixtures: FixtureTimelineSummary[];
  events: TimelineEvent[];
  summary: {
    totalGoals: number;
    totalAssists: number;
    totalYellowCards: number;
    totalRedCards: number;
    totalSaves: number;
    totalBonus: number;
  };
  generatedAt: string;
}

// ============================================================
// Toast Notification Types
// ============================================================

export type ToastType = "success" | "error" | "info" | "warning";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  id?: string;
  title?: string;
  duration?: number;
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  title?: string;
  duration: number;
  action?: ToastAction;
  createdAt: number;
}

// ============================================================
// Payout Dead-Letter Types
// ============================================================

export enum FailedPayoutStatus {
  PENDING = "PENDING",
  RETRYING = "RETRYING",
  RESOLVED = "RESOLVED",
  DISCARDED = "DISCARDED",
}

export interface FailedPayoutRecord {
  id: string;
  type: TransactionType | string;
  leagueId: string;
  memberIds: string[];
  recipients: string[];
  amountPerRecipient: string | number;
  error: string;
  errorCode: number | null;
  recoverable: boolean;
  attempts: number;
  status: FailedPayoutStatus;
  retryNote?: string | null;
  discardReason?: string | null;
  claimedBy?: string | null;
  claimedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

