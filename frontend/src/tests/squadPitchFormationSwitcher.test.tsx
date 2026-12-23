import "./testSupport/jsdomBootstrap";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Position, type Player } from "../types";
import { useTeamStore, type LocalSquadPlayer } from "../store/teamStore";
import { FormationBuilder } from "../components/pitch/FormationBuilder";
import { Pitch } from "../components/pitch/Pitch";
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
    firstName: "Player",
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

describe("Squad Pitch formation switcher component tests", () => {
  beforeEach(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost:3000/team",
    });
    setGlobal("window", dom.window);
    setGlobal("document", dom.window.document);
    setGlobal("HTMLElement", dom.window.HTMLElement);
    setGlobal("Node", dom.window.Node);
    setGlobal("ResizeObserver", MockResizeObserver);
    setGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
    setGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));

    container = dom.window.document.getElementById("root")!;
    root = createRoot(container);

    useTeamStore.setState({
      players: buildValidSquad442(),
      selectedPlayerId: null,
      activeDragPlayer: null,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    dom.window.close();
  });

  it("renders Pitch with initial 4-4-2 formation and 11 starters", () => {
    act(() => {
      root.render(
        <div>
          <FormationBuilder />
          <Pitch />
        </div>
      );
    });

    const pitch = container.querySelector("[data-testid='pitch']");
    assert.ok(pitch, "Pitch should render");
    assert.ok(pitch.textContent?.includes("4-4-2"), "Pitch should display 4-4-2 formation");
    assert.ok(pitch.textContent?.includes("11"), "Pitch should display 11 starters");
  });

  it("switches formation via FormationBuilder and updates Pitch", () => {
    act(() => {
      root.render(
        <div>
          <FormationBuilder />
          <Pitch />
        </div>
      );
    });

    const buttons = Array.from(container.querySelectorAll("button"));
    const targetBtn = buttons.find((btn) => btn.textContent?.includes("3-5-2"));
    assert.ok(targetBtn, "3-5-2 formation button should be rendered");

    act(() => {
      targetBtn.click();
    });

    const starters = useTeamStore.getState().players.filter((p) => p.isStarter);
    assert.equal(starters.length, 11, "Should still have 11 starters after switching");
    assert.equal(detectFormation(starters), "3-5-2", "Store formation should update to 3-5-2");

    const pitch = container.querySelector("[data-testid='pitch']");
    assert.ok(pitch?.textContent?.includes("3-5-2"), "Pitch should display updated 3-5-2 formation");
  });

  it("renders buttons for all legal formations", () => {
    act(() => {
      root.render(<FormationBuilder />);
    });

    const text = container.textContent ?? "";
    for (const formation of LEGAL_FORMATIONS) {
      assert.ok(text.includes(formation), `FormationBuilder should include ${formation}`);
    }
  });
});
