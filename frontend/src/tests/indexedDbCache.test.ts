import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearReadCache,
  deleteCachedEntry,
  getCachedEntry,
  loadFixturesCache,
  loadGameweeksCache,
  loadLeagueStandingsCache,
  saveFixturesCache,
  saveGameweeksCache,
  saveLeagueStandingsCache,
  setCachedEntry,
} from "../lib/indexedDbCache";

function createMockIndexedDb(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === "function") (req.onerror as () => void)();
      }
    });
    return req as unknown as IDBRequest<T>;
  }

  return {
    open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const storeMap = stores.get(name)!;

      const db = {
        objectStoreNames: {
          contains: (storeName: string) => storeName === "readCache",
        },
        createObjectStore: () => ({}),
        close: () => undefined,
        transaction: () => {
          const tx: Record<string, unknown> = {
            oncomplete: null,
            objectStore: () => ({
              get: (key: string) => makeRequest(() => storeMap.get(key)),
              put: (value: { key: string }) =>
                makeRequest(() => {
                  storeMap.set(value.key, value);
                  return value.key;
                }),
              delete: (key: string) =>
                makeRequest(() => {
                  storeMap.delete(key);
                  return undefined;
                }),
              clear: () =>
                makeRequest(() => {
                  storeMap.clear();
                  return undefined;
                }),
            }),
          };
          queueMicrotask(() => {
            if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
          });
          return tx;
        },
      };

      const openReq: Record<string, unknown> = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        if (typeof openReq.onupgradeneeded === "function") {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === "function") {
          (openReq.onsuccess as () => void)();
        }
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe("IndexedDB offline-first read cache (issue #653)", () => {
  it("stores and retrieves League Standings with metadata", async () => {
    const idb = createMockIndexedDb();
    const standings = [
      { rank: 1, userId: "u1", username: "alice", squadName: "Alice FC", totalPoints: 1450 },
      { rank: 2, userId: "u2", username: "bob", squadName: "Bob XI", totalPoints: 1390 },
    ] as any[];

    const ok = await saveLeagueStandingsCache(
      "league-42",
      { standings, completedGameweeks: [{ id: 10, name: "Gameweek 10" }] },
      { idb, now: 1_000_000 }
    );
    assert.equal(ok, true);

    const loaded = await loadLeagueStandingsCache("league-42", { idb, now: 1_000_500 });
    assert.ok(loaded);
    assert.equal(loaded.isStale, false);
    assert.equal(loaded.data.standings.length, 2);
    assert.equal(loaded.data.standings[0].username, "alice");
    assert.equal(loaded.data.completedGameweeks?.[0]?.id, 10);
  });

  it("stores and retrieves Fixtures and Gameweeks by key", async () => {
    const idb = createMockIndexedDb();
    const fixtures = [{ id: 101, gameweekId: 12, finished: false, started: false }] as any[];
    const gameweeks = [{ id: 12, name: "Gameweek 12", isCurrent: true }] as any[];

    assert.equal(await saveFixturesCache(12, fixtures, { idb, now: 5_000 }), true);
    assert.equal(await saveGameweeksCache(gameweeks, { idb, now: 5_000 }), true);

    const loadedFix = await loadFixturesCache(12, { idb, now: 6_000 });
    const loadedGw = await loadGameweeksCache({ idb, now: 6_000 });

    assert.equal(loadedFix?.data[0]?.id, 101);
    assert.equal(loadedGw?.data[0]?.isCurrent, true);
  });

  it("marks expired entries as stale and respects allowStale=false", async () => {
    const idb = createMockIndexedDb();
    await setCachedEntry("standings:ttl-test", { standings: [] }, { idb, now: 1000, ttlMs: 500 });

    const stale = await getCachedEntry("standings:ttl-test", { idb, now: 2000, allowStale: true });
    assert.ok(stale);
    assert.equal(stale.isStale, true);

    const rejected = await getCachedEntry("standings:ttl-test", { idb, now: 2000, allowStale: false });
    assert.equal(rejected, null);
  });

  it("supports deleting individual entries and clearing the cache", async () => {
    const idb = createMockIndexedDb();
    await setCachedEntry("k1", { v: 1 }, { idb });
    await setCachedEntry("k2", { v: 2 }, { idb });

    assert.equal(await deleteCachedEntry("k1", { idb }), true);
    assert.equal(await getCachedEntry("k1", { idb }), null);
    assert.ok(await getCachedEntry("k2", { idb }));

    assert.equal(await clearReadCache({ idb }), true);
    assert.equal(await getCachedEntry("k2", { idb }), null);
  });

  it("degrades gracefully when indexedDB is unavailable or throws", async () => {
    assert.equal(await saveLeagueStandingsCache("l1", { standings: [] }, { idb: null }), false);
    assert.equal(await loadLeagueStandingsCache("l1", { idb: null }), null);

    const throwingIdb = {
      open() {
        throw new Error("SecurityError: indexedDB disabled");
      },
    } as unknown as IDBFactory;

    assert.equal(await setCachedEntry("k", { a: 1 }, { idb: throwingIdb }), false);
    assert.equal(await getCachedEntry("k", { idb: throwingIdb }), null);
  });
});
