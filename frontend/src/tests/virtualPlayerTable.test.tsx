import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { useVirtualList } from "../hooks/useVirtualList";

let dom: JSDOM;
let root: Root;
let container: HTMLElement;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

interface MockPlayer {
  id: number;
  name: string;
}

function makePlayers(count: number): MockPlayer[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    name: `Player ${i + 1}`,
  }));
}

function VirtualHarness({
  items,
  itemHeight = 52,
  overscan = 10,
  fallbackHeight = 884,
}: {
  items: MockPlayer[];
  itemHeight?: number;
  overscan?: number;
  fallbackHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { virtualItems, totalHeight, startIndex, endIndex } = useVirtualList(
    items,
    itemHeight,
    ref,
    overscan,
    fallbackHeight
  );

  return (
    <div
      ref={ref}
      data-testid="scroll-box"
      style={{ height: fallbackHeight, overflowY: "auto" }}
      data-start={startIndex}
      data-end={endIndex}
      data-total-height={totalHeight}
    >
      <div style={{ position: "relative", height: totalHeight }}>
        <table>
          <tbody>
            {virtualItems.map(({ index, item, offsetTop }) => (
              <tr
                key={item.id}
                data-testid="virtual-row"
                data-index={index}
                style={{ position: "absolute", top: offsetTop, height: itemHeight }}
              >
                <td>{item.name}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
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

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
});

describe("useVirtualList (issue #652)", () => {
  it("renders only the visible viewport window + overscan for 750+ rows", async () => {
    const players = makePlayers(750);
    await act(async () => {
      root.render(<VirtualHarness items={players} itemHeight={52} overscan={10} fallbackHeight={884} />);
    });

    const box = container.querySelector('[data-testid="scroll-box"]') as HTMLElement;
    const rows = container.querySelectorAll('[data-testid="virtual-row"]');

    assert.equal(box.dataset.totalHeight, String(750 * 52));
    // 884 / 52 = 17 visible rows + 10 overscan = 28 rows (indices 0..27)
    assert.ok(rows.length > 0 && rows.length <= 35, `expected bounded DOM rows, got ${rows.length}`);
    assert.equal((rows[0] as HTMLElement).dataset.index, "0");
  });

  it("updates the rendered window when scrolled down in a 750+ row table", async () => {
    const players = makePlayers(750);
    await act(async () => {
      root.render(<VirtualHarness items={players} itemHeight={52} overscan={5} fallbackHeight={520} />);
    });

    const box = container.querySelector('[data-testid="scroll-box"]') as HTMLElement;
    Object.defineProperty(box, "clientHeight", { value: 520, configurable: true });
    Object.defineProperty(box, "scrollTop", { value: 52 * 400, configurable: true });

    await act(async () => {
      box.dispatchEvent(new dom.window.Event("scroll"));
    });

    const rows = Array.from(container.querySelectorAll('[data-testid="virtual-row"]')) as HTMLElement[];
    const indices = rows.map((r) => Number(r.dataset.index));
    assert.ok(indices.includes(400), "expected row 400 to be rendered after scrolling");
    assert.ok(!indices.includes(0), "expected row 0 to be unmounted after scrolling to row 400");
    assert.equal(rows[0]!.style.top, `${Number(rows[0]!.dataset.index) * 52}px`);
  });

  it("handles empty lists and invalid itemHeight gracefully", async () => {
    await act(async () => {
      root.render(<VirtualHarness items={[]} itemHeight={52} />);
    });
    assert.equal(container.querySelectorAll('[data-testid="virtual-row"]').length, 0);

    await act(async () => {
      root.render(<VirtualHarness items={makePlayers(10)} itemHeight={0} />);
    });
    const box = container.querySelector('[data-testid="scroll-box"]') as HTMLElement;
    assert.equal(box.dataset.totalHeight, "0");
    assert.equal(container.querySelectorAll('[data-testid="virtual-row"]').length, 0);
  });
});
