import type { Fixture, Gameweek, LeagueStandingsEntry } from "@/types";

const DB_NAME = "fxi-read-cache";
const DB_VERSION = 1;
const STORE_NAME = "readCache";
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export interface CachedRecord<T> {
  key: string;
  data: T;
  savedAt: string;
  expiresAt: number;
}

export interface CacheLookupResult<T> {
  data: T;
  savedAt: string;
  isStale: boolean;
}

function resolveIdb(customIdb?: IDBFactory | null): IDBFactory | null {
  if (customIdb !== undefined) return customIdb;
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { indexedDB?: IDBFactory }).indexedDB ?? null;
}

function openCacheDb(customIdb?: IDBFactory | null): Promise<IDBDatabase | null> {
  const idb = resolveIdb(customIdb);
  if (!idb) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const request = idb.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedEntry<T>(
  key: string,
  options: { allowStale?: boolean; now?: number; idb?: IDBFactory | null } = {}
): Promise<CacheLookupResult<T> | null> {
  const db = await openCacheDb(options.idb);
  if (!db) return null;

  const now = options.now ?? Date.now();
  const allowStale = options.allowStale ?? true;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => {
        const record = req.result as CachedRecord<T> | undefined;
        if (!record) {
          resolve(null);
          return;
        }
        const isStale = now > record.expiresAt;
        if (isStale && !allowStale) {
          resolve(null);
          return;
        }
        resolve({
          data: record.data,
          savedAt: record.savedAt,
          isStale,
        });
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function setCachedEntry<T>(
  key: string,
  data: T,
  options: { ttlMs?: number; now?: number; idb?: IDBFactory | null } = {}
): Promise<boolean> {
  const db = await openCacheDb(options.idb);
  if (!db) return false;

  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const record: CachedRecord<T> = {
    key,
    data,
    savedAt: new Date(now).toISOString(),
    expiresAt: now + ttlMs,
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function deleteCachedEntry(
  key: string,
  options: { idb?: IDBFactory | null } = {}
): Promise<boolean> {
  const db = await openCacheDb(options.idb);
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearReadCache(options: { idb?: IDBFactory | null } = {}): Promise<boolean> {
  const db = await openCacheDb(options.idb);
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export interface StandingsCachePayload {
  standings: LeagueStandingsEntry[];
  completedGameweeks?: Array<{ id: number; name: string; deadlineTime?: string }>;
}

export function saveLeagueStandingsCache(
  leagueId: string,
  payload: StandingsCachePayload,
  options?: { ttlMs?: number; now?: number; idb?: IDBFactory | null }
): Promise<boolean> {
  return setCachedEntry(`standings:${leagueId}`, payload, options);
}

export function loadLeagueStandingsCache(
  leagueId: string,
  options?: { allowStale?: boolean; now?: number; idb?: IDBFactory | null }
): Promise<CacheLookupResult<StandingsCachePayload> | null> {
  return getCachedEntry<StandingsCachePayload>(`standings:${leagueId}`, options);
}

export function saveFixturesCache(
  gameweekId: number,
  fixtures: Fixture[],
  options?: { ttlMs?: number; now?: number; idb?: IDBFactory | null }
): Promise<boolean> {
  return setCachedEntry(`fixtures:${gameweekId}`, fixtures, options);
}

export function loadFixturesCache(
  gameweekId: number,
  options?: { allowStale?: boolean; now?: number; idb?: IDBFactory | null }
): Promise<CacheLookupResult<Fixture[]> | null> {
  return getCachedEntry<Fixture[]>(`fixtures:${gameweekId}`, options);
}

export function saveGameweeksCache(
  gameweeks: Gameweek[],
  options?: { ttlMs?: number; now?: number; idb?: IDBFactory | null }
): Promise<boolean> {
  return setCachedEntry("gameweeks:all", gameweeks, options);
}

export function loadGameweeksCache(
  options?: { allowStale?: boolean; now?: number; idb?: IDBFactory | null }
): Promise<CacheLookupResult<Gameweek[]> | null> {
  return getCachedEntry<Gameweek[]>("gameweeks:all", options);
}
