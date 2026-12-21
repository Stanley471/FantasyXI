import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Position, type Player } from "../types";
import { PlayerDetailsModal } from "../components/players/PlayerDetailsModal";
import { LeaveLeagueModal } from "../components/leagues/LeaveLeagueModal";

let dom: JSDOM;
let root: Root;
let container: HTMLElement;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

const player: Player = {
  id: 1, fplId: 1, firstName: "Test", lastName: "Player", displayName: "Test Player",
  position: Position.FWD, teamId: 1, price: 100, totalPoints: 50, minutesPlayed: 900,
  goalsScored: 5, assists: 2, cleanSheets: 0, form: 4.5, photoUrl: null, isAvailable: true,
};

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("navigator", dom.window.navigator);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setGlobal("localStorage", { getItem: () => null });
  const fixtures = Array.from({ length: 6 }, (_, i) => ({
    fixtureId: i + 1, gameweekId: i + 1, kickoffTime: null, isHome: true,
    opponentShortName: `T${i + 1}`, fdr: (i % 5) + 1,
  }));
  setGlobal("fetch", async () => ({
    status: 200,
    ok: true,
    json: async () => ({ success: true, data: { gameweeks: fixtures.map((f) => ({ fixtures: [f] })) } }),
  }));
  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

describe("PlayerDetailsModal (#688)", () => {
  it("shows the next five fixtures with FDR colours", async () => {
    await act(async () => root.render(<PlayerDetailsModal player={player} onClose={() => {}} />));
    const tab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent === "Fixtures")!;
    await act(async () => {
      tab.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(container.querySelectorAll("li").length, 5);
    assert.match(container.querySelector('[aria-label="Difficulty 5 of 5"]')!.className, /bg-rose-700/);
  });
});

describe("LeaveLeagueModal (#689)", () => {
  const render = (hasPaid: boolean) =>
    act(async () =>
      root.render(
        <LeaveLeagueModal
          isOpen leagueName="Cup" isActive={false} entryFee={10} hasPaid={hasPaid}
          isLeaving={false} onConfirm={() => {}} onCancel={() => {}}
        />
      )
    );
  const leaveButton = () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Leave League"))!;

  it("blocks leaving once the entry fee is in escrow", async () => {
    await render(true);
    assert.equal(leaveButton().disabled, true);
  });

  it("asks for confirmation before an unpaid member leaves", async () => {
    await render(false);
    assert.equal(leaveButton().disabled, false);
    assert.match(container.textContent!, /paid league/);
  });
});
