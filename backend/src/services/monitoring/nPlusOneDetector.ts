import { AsyncLocalStorage } from "node:async_hooks";

export interface QueryEventLike {
  query: string;
  params?: string;
  duration?: number;
}

export interface NPlusOneFinding {
  pattern: string;
  count: number;
  threshold: number;
  sampleQuery: string;
  scopeName: string;
  totalDurationMs: number;
}

export interface NPlusOneDetectorOptions {
  enabled?: boolean;
  threshold?: number;
  strict?: boolean;
  onDetect?: (finding: NPlusOneFinding) => void;
}

interface ScopeState {
  scopeName: string;
  counts: Map<string, { count: number; sampleQuery: string; totalDurationMs: number; alerted: boolean }>;
  findings: NPlusOneFinding[];
}

export function isNPlusOneDetectorActive(env = process.env): boolean {
  if (env.N_PLUS_ONE_DETECTOR_ENABLED === "false") return false;
  if (env.N_PLUS_ONE_DETECTOR_ENABLED === "true") return true;
  const nodeEnv = env.NODE_ENV ?? "development";
  return nodeEnv === "development" || nodeEnv === "test";
}

export function normalizeSqlPattern(sql: string): string {
  return sql
    .trim()
    // Collapse single-quoted string literals
    .replace(/'(?:''|[^'])*'/g, "'?'")
    // Collapse positional parameters ($1, $2, ...)
    .replace(/\$\d+/g, "$?")
    // Collapse numeric literals not inside identifiers
    .replace(/\b\d+(?:\.\d+)?\b/g, "?")
    // Collapse IN (?, ?, ...) lists into a single canonical IN (?)
    .replace(/\bIN\s*\(\s*(?:\$\?|\?)(?:\s*,\s*(?:\$\?|\?))*\s*\)/gi, "IN (?)")
    // Normalize whitespace
    .replace(/\s+/g, " ");
}

export class NPlusOneDetector {
  private readonly storage = new AsyncLocalStorage<ScopeState>();
  private readonly threshold: number;
  private readonly strict: boolean;
  private readonly enabled: boolean;
  private readonly onDetect?: (finding: NPlusOneFinding) => void;
  private readonly recentFindings: NPlusOneFinding[] = [];

  constructor(options: NPlusOneDetectorOptions = {}) {
    this.enabled = options.enabled ?? isNPlusOneDetectorActive();
    this.threshold = Math.max(2, options.threshold ?? Number(process.env.N_PLUS_ONE_THRESHOLD || 5));
    this.strict = options.strict ?? process.env.N_PLUS_ONE_STRICT === "true";
    this.onDetect = options.onDetect;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  runInScope<T>(scopeName: string, fn: () => T): T {
    if (!this.enabled) return fn();
    const state: ScopeState = {
      scopeName,
      counts: new Map(),
      findings: [],
    };
    return this.storage.run(state, fn);
  }

  observe(event: QueryEventLike): NPlusOneFinding | null {
    if (!this.enabled || !event?.query) return null;
    const state = this.storage.getStore();
    if (!state) return null;

    const pattern = normalizeSqlPattern(event.query);
    if (!pattern || /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.test(pattern)) {
      return null;
    }

    const entry = state.counts.get(pattern) ?? {
      count: 0,
      sampleQuery: event.query.trim(),
      totalDurationMs: 0,
      alerted: false,
    };
    entry.count += 1;
    entry.totalDurationMs += event.duration ?? 0;
    state.counts.set(pattern, entry);

    if (entry.count >= this.threshold && !entry.alerted) {
      entry.alerted = true;
      const finding: NPlusOneFinding = {
        pattern,
        count: entry.count,
        threshold: this.threshold,
        sampleQuery: entry.sampleQuery,
        scopeName: state.scopeName,
        totalDurationMs: entry.totalDurationMs,
      };
      state.findings.push(finding);
      this.recentFindings.push(finding);
      if (this.recentFindings.length > 200) {
        this.recentFindings.shift();
      }
      if (this.onDetect) {
        this.onDetect(finding);
      } else {
        console.warn(
          `[n+1-detector] Detected ${finding.count} repeated queries in "${finding.scopeName}": ${finding.pattern}`
        );
      }
      if (this.strict) {
        throw new Error(
          `N+1 query pattern detected (${finding.count}x >= ${finding.threshold}) in ${finding.scopeName}: ${finding.pattern}`
        );
      }
      return finding;
    }

    return null;
  }

  getScopeFindings(): NPlusOneFinding[] {
    return [...(this.storage.getStore()?.findings ?? [])];
  }

  getRecentFindings(): NPlusOneFinding[] {
    return [...this.recentFindings];
  }

  reset(): void {
    this.recentFindings.length = 0;
    const state = this.storage.getStore();
    if (state) {
      state.counts.clear();
      state.findings.length = 0;
    }
  }
}

export const nPlusOneDetector = new NPlusOneDetector();
