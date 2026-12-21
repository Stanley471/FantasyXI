import "./testSupport/jsdomBootstrap";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Position, type Player } from "../types";
import { useTeamStore, type LocalSquadPlayer } from "../store/teamStore";
import { FormationBuilder } from "../components/pitch/FormationBuilder";
import { BudgetBar } from "../components/team/BudgetBar";
import { PlayerPickerModal } from "../components/team/PlayerPickerModal";
import { LEGAL_FORMATIONS } from "../lib/dragDropFormation";
import { detectFormation } from "../lib/formation";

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

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makePlayer(id: number, position: Position, teamId: number): Player {
  return {
    id,
    fplId: id,
    firstName: `Player`,
    lastName: `${id}`,
    displayName: `Player ${id}`,
    position,
    teamId,
    price: 50,
    totalPoints: 40,
    minutesPlayed: 900,
    goalsScored: 2,
    assists: 2,
    cleanSheets: 2,
    form: 4.0,
    photoUrl: null,
    isAvailable: true,
  };
}

function buildValidSquad442(): LocalSquadPlayer[] {
  const starters: Array<[number, Position, number]> = [
    [1, Position.GKP, 1],
    [2, Position.DEF, 2],
    [3, Position.DEF, 3],
    [4, Position.DEF, 4],
    [5, Position.DEF, 5],
    [6, Position.MID, 6],
    [7, Position.MID, 7],
    [8, Position.MID, 8],
    [9, Position.MID, 9],
    [10, Position.FWD, 10],
    [11, Position.FWD, 11],
  ];
  const bench: Array<[number, Position, number]> = [
    [12, Position.GKP, 12],
    [13, Position.DEF, 13],
    [14, Position.MID, 14],
    [15, Position.FWD, 15],
  ];

  return [
    ...starters.map(([id, pos, teamId], idx) => ({
      playerId: id,
      player: makePlayer(id, pos, teamId),
      isStarter: true,
      isCaptain: idx === 5,
      isViceCaptain: idx === 9,
      positionOrder: idx + 1,
    })),
    ...bench.map(([id, pos, teamId], idx) => ({
      playerId: id,
      player: makePlayer(id, pos, teamId),
      isStarter: false,
      isCaptain: false,
      isViceCaptain: false,
      positionOrder: 12 + idx,
    })),
  ];
}

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("navigator", dom.window.navigator);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setGlobal("localStorage", { getItem: () => null });
  setGlobal("ResizeObserver", MockResizeObserver);
  setGlobal("fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: [] }),
  }));

  useTeamStore.setState({
    players: buildValidSquad442(),
    selectedPlayerId: null,
    substitutionFeedback: null,
    activeModalState: {
      isOpen: false,
      requiredPosition: null,
      replacingPlayer: null,
    },
  });

  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  dom.window.close();
});

describe("FormationBuilder keyboard shortcut hints (#699)", () => {
  it("renders numbered shortcut hints and aria-keyshortcuts on every formation button", () => {
    act(() => root.render(<FormationBuilder />));

    LEGAL_FORMATIONS.forEach((formation, index) => {
      const btn = container.querySelector(
        `[data-testid="formation-${formation}"]`
      ) as HTMLButtonElement;
      assert.ok(btn, `missing formation button for ${formation}`);
      assert.equal(btn.getAttribute("aria-keyshortcuts"), String(index + 1));
      const hint = btn.querySelector('[data-testid="shortcut-hint"]');
      assert.equal(hint?.textContent, String(index + 1));
    });

    const legend = container.querySelector(
      '[data-testid="formation-shortcut-hints"]'
    );
    assert.match(legend?.textContent ?? "", new RegExp(`1-${LEGAL_FORMATIONS.length}`));
    assert.match(legend?.textContent ?? "", /T/);
    assert.match(legend?.textContent ?? "", /Space/);
  });

  it("switches formations on numeric shortcut keydown and ignores typing in inputs", () => {
    act(() => root.render(<FormationBuilder />));

    const targetIndex = LEGAL_FORMATIONS.indexOf("4-3-3");
    assert.ok(targetIndex >= 0);

    // Typing inside an input must not switch formation
    const input = dom.window.document.createElement("input");
    dom.window.document.body.appendChild(input);
    act(() => {
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: String(targetIndex + 1),
          bubbles: true,
        })
      );
    });
    assert.equal(
      detectFormation(useTeamStore.getState().players.filter((p) => p.isStarter)),
      "4-4-2"
    );

    // Pressing the shortcut key on window switches to 4-3-3
    act(() => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: String(targetIndex + 1),
          bubbles: true,
        })
      );
    });
    assert.equal(
      detectFormation(useTeamStore.getState().players.filter((p) => p.isStarter)),
      "4-3-3"
    );
  });
});

describe("Squad transfer and budget controls keyboard shortcut hints (#699)", () => {
  it("renders shortcut hints and aria-keyshortcuts on BudgetBar Auto-Pick and Save buttons", () => {
    act(() =>
      root.render(
        <BudgetBar onAutoPick={() => {}} onSave={() => {}} canSave={true} />
      )
    );

    const autoPickBtn = container.querySelector(
      '[data-testid="auto-pick-button"]'
    ) as HTMLButtonElement;
    const saveBtn = container.querySelector(
      '[data-testid="save-squad-button"]'
    ) as HTMLButtonElement;

    assert.equal(autoPickBtn.getAttribute("aria-keyshortcuts"), "a");
    assert.equal(
      autoPickBtn.querySelector('[data-testid="shortcut-hint"]')?.textContent,
      "A"
    );
    assert.equal(
      saveBtn.getAttribute("aria-keyshortcuts"),
      "Control+s Meta+s"
    );
    assert.equal(
      saveBtn.querySelector('[data-testid="shortcut-hint"]')?.textContent,
      "Ctrl+S"
    );
  });

  it("renders transfer modal shortcut hints, focuses search on '/', and closes on Escape", () => {
    let closedCount = 0;

    act(() =>
      root.render(
        <PlayerPickerModal
          isOpen={true}
          onClose={() => {
            closedCount += 1;
          }}
          currentSquadPlayerIds={[1, 2, 3]}
          clubCounts={{ 1: 1 }}
          remainingBudget={150}
          onSelectPlayer={() => {}}
        />
      )
    );

    const hintBar = container.querySelector(
      '[data-testid="transfer-shortcut-hints"]'
    );
    assert.match(hintBar?.textContent ?? "", /Focus search/);
    assert.match(hintBar?.textContent ?? "", /Close/);

    const searchInput = container.querySelector(
      'input[type="text"]'
    ) as HTMLInputElement;
    assert.equal(searchInput.getAttribute("aria-keyshortcuts"), "/");

    act(() => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "/", bubbles: true })
      );
    });
    assert.equal(dom.window.document.activeElement, searchInput);

    act(() => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        })
      );
    });
    assert.equal(closedCount, 1);
  });
});
