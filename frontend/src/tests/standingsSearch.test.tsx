import "./testSupport/jsdomBootstrap";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { MembershipStatus, type LeagueStandingsEntry } from "../types";
import { filterStandings, normalizeStandingsQuery } from "../lib/standingsFilter";
import { StandingsTable } from "../components/leagues/StandingsTable";

const SAMPLE_STANDINGS: LeagueStandingsEntry[] = [
  {
    rank: 1,
    userId: "u1",
    username: "alice_fpl",
    squadId: "s1",
    squadName: "Arsenal Invincibles",
    membershipStatus: MembershipStatus.ACTIVE,
    totalPoints: 245,
    bestGameweekPoints: 82,
    gameweekScores: [],
    joinedAt: "2026-08-01T00:00:00Z",
  },
  {
    rank: 2,
    userId: "u2",
    username: "bob_striker",
    squadId: "s2",
    squadName: "Stellar Rovers FC",
    membershipStatus: MembershipStatus.ACTIVE,
    totalPoints: 230,
    bestGameweekPoints: 76,
    gameweekScores: [],
    joinedAt: "2026-08-02T00:00:00Z",
  },
  {
    rank: 3,
    userId: "u3",
    username: "charlie_dev",
    squadId: "s3",
    squadName: "North London XI",
    membershipStatus: MembershipStatus.PENDING,
    totalPoints: 198,
    bestGameweekPoints: 65,
    gameweekScores: [],
    joinedAt: "2026-08-03T00:00:00Z",
  },
];

let dom: JSDOM;
let root: Root;
let container: HTMLElement;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value"
  )?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  dom.window.close();
});

describe("filterStandings (#685)", () => {
  it("normalizes whitespace, casing, and clamps overly long queries", () => {
    assert.equal(normalizeStandingsQuery("  Arsenal   FC  "), "arsenal fc");
    assert.equal(normalizeStandingsQuery("a".repeat(200)).length, 100);
  });

  it("matches managers by username with or without leading @ and by team name", () => {
    assert.deepEqual(
      filterStandings(SAMPLE_STANDINGS, "ALICE").map((e) => e.userId),
      ["u1"]
    );
    assert.deepEqual(
      filterStandings(SAMPLE_STANDINGS, "@bob_striker").map((e) => e.userId),
      ["u2"]
    );
    assert.deepEqual(
      filterStandings(SAMPLE_STANDINGS, "north london").map((e) => e.userId),
      ["u3"]
    );
  });

  it("supports multi-word queries across manager and team name without mutating ranks", () => {
    const matched = filterStandings(SAMPLE_STANDINGS, "charlie london");
    assert.equal(matched.length, 1);
    assert.equal(matched[0].userId, "u3");
    assert.equal(matched[0].rank, 3);
  });

  it("handles regex metacharacters safely without throwing", () => {
    const result = filterStandings(SAMPLE_STANDINGS, "([a-z]+)*$?\\");
    assert.deepEqual(result, []);
  });
});

describe("StandingsTable search bar (#685)", () => {
  it("filters desktop rows and mobile cards by manager name or team name and preserves original rank", () => {
    act(() =>
      root.render(
        <StandingsTable standings={SAMPLE_STANDINGS} entryFee={10} prizePool={100} />
      )
    );

    const input = container.querySelector(
      '[data-testid="standings-search-input"]'
    ) as HTMLInputElement;
    assert.ok(input);
    assert.equal(
      container.querySelector('[data-testid="standings-search-count"]')?.textContent,
      "3 managers"
    );
    assert.equal(container.querySelectorAll("tbody tr").length, 3);
    assert.equal(container.querySelectorAll('[data-testid="standings-card"]').length, 3);

    // Filter by team name
    act(() => {
      setInputValue(input, "Stellar Rovers");
    });

    assert.equal(container.querySelectorAll("tbody tr").length, 1);
    assert.equal(container.querySelectorAll('[data-testid="standings-card"]').length, 1);
    assert.match(container.querySelector("tbody tr")?.textContent ?? "", /@bob_striker/);
    assert.match(container.querySelector("tbody tr")?.textContent ?? "", /2/);
    assert.equal(
      container.querySelector('[data-testid="standings-search-count"]')?.textContent,
      "Showing 1 of 3 managers"
    );

    // Filter by @username handle
    act(() => {
      setInputValue(input, "@charlie");
    });

    assert.equal(container.querySelectorAll("tbody tr").length, 1);
    assert.match(container.querySelector("tbody tr")?.textContent ?? "", /North London XI/);
  });

  it("shows a no-matches state with a working Clear search button and supports Escape to clear", () => {
    act(() => root.render(<StandingsTable standings={SAMPLE_STANDINGS} />));

    const input = container.querySelector(
      '[data-testid="standings-search-input"]'
    ) as HTMLInputElement;

    act(() => {
      setInputValue(input, "NonExistentTeam");
    });

    assert.ok(container.querySelector('[data-testid="standings-no-matches"]'));
    assert.equal(
      container.querySelector('[data-testid="standings-search-count"]')?.textContent,
      "Showing 0 of 3 managers"
    );

    const resetBtn = container.querySelector(
      '[data-testid="standings-reset-search"]'
    ) as HTMLButtonElement;
    assert.ok(resetBtn);

    act(() => {
      resetBtn.click();
    });

    assert.equal(container.querySelectorAll("tbody tr").length, 3);
    assert.equal(input.value, "");

    // Type again and press Escape
    act(() => {
      setInputValue(input, "alice");
    });
    assert.equal(container.querySelectorAll("tbody tr").length, 1);

    act(() => {
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    assert.equal(container.querySelectorAll("tbody tr").length, 3);
  });

  it("hides the search bar when league has zero teams or when showSearchBar is false", () => {
    act(() => root.render(<StandingsTable standings={[]} />));
    assert.equal(container.querySelector('[data-testid="standings-search-bar"]'), null);
    assert.match(container.textContent ?? "", /No teams have joined this league yet/);

    act(() =>
      root.render(<StandingsTable standings={SAMPLE_STANDINGS} showSearchBar={false} />)
    );
    assert.equal(container.querySelector('[data-testid="standings-search-bar"]'), null);
    assert.equal(container.querySelectorAll("tbody tr").length, 3);
  });
});
