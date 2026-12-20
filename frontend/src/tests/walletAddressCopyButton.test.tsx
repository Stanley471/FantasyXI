import "./testSupport/jsdomBootstrap";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
  WalletAddressCopyButton,
  truncatePublicKey,
} from "../components/stellar/WalletAddressCopyButton";

const STELLAR_PUBKEY =
  "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
let copiedValues: string[];

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  copiedValues = [];
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("navigator", {
    clipboard: {
      writeText: async (text: string) => {
        copiedValues.push(text);
      },
    },
  });
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  dom.window.close();
});

describe("truncatePublicKey", () => {
  it("truncates standard 56-character Stellar public keys with default 6...4 slices", () => {
    assert.equal(truncatePublicKey(STELLAR_PUBKEY), "GAAZI4...CWN7");
  });

  it("supports custom prefix/suffix lengths and preserves short values", () => {
    assert.equal(truncatePublicKey(STELLAR_PUBKEY, 4, 4), "GAAZ...CWN7");
    assert.equal(truncatePublicKey("GSHORTKEY", 6, 4), "GSHORTKEY");
    assert.equal(truncatePublicKey("   "), "");
  });
});

describe("WalletAddressCopyButton (#701)", () => {
  it("displays truncated public key with full key title and copies the full public key", async () => {
    const toastEvents: Array<{ message: string; type: string }> = [];
    const listener = (e: Event) => {
      const detail = (e as CustomEvent<{ message: string; type: string }>)
        .detail;
      if (detail) toastEvents.push(detail);
    };
    dom.window.addEventListener("fantasyxi:toast", listener);

    act(() =>
      root.render(
        <WalletAddressCopyButton
          publicKey={STELLAR_PUBKEY}
          prefixChars={6}
          suffixChars={4}
        />
      )
    );

    const display = container.querySelector(
      '[data-testid="wallet-address-display"]'
    ) as HTMLElement;
    const copyBtn = container.querySelector(
      '[data-testid="wallet-address-copy-button"]'
    ) as HTMLButtonElement;
    const status = container.querySelector(
      '[data-testid="wallet-copy-status"]'
    ) as HTMLElement;

    assert.equal(display.textContent, "GAAZI4...CWN7");
    assert.equal(display.getAttribute("title"), STELLAR_PUBKEY);
    assert.equal(copyBtn.getAttribute("aria-label"), "Copy full wallet address");

    await act(async () => {
      copyBtn.click();
    });

    assert.deepEqual(copiedValues, [STELLAR_PUBKEY]);
    assert.match(container.textContent ?? "", /Copied!/);
    assert.equal(status.textContent, "Wallet address copied to clipboard");
    assert.equal(toastEvents.length, 1);
    assert.equal(toastEvents[0].type, "success");

    dom.window.removeEventListener("fantasyxi:toast", listener);
  });

  it("keeps address click separate from copy action in header variant", async () => {
    let manageClicks = 0;

    act(() =>
      root.render(
        <WalletAddressCopyButton
          publicKey={STELLAR_PUBKEY}
          prefixChars={4}
          suffixChars={4}
          variant="header"
          showWalletIcon
          onAddressClick={() => {
            manageClicks += 1;
          }}
        />
      )
    );

    const manageBtn = container.querySelector(
      '[data-testid="wallet-address-manage-button"]'
    ) as HTMLButtonElement;
    const copyBtn = container.querySelector(
      '[data-testid="wallet-address-copy-button"]'
    ) as HTMLButtonElement;

    await act(async () => {
      copyBtn.click();
    });
    assert.deepEqual(copiedValues, [STELLAR_PUBKEY]);
    assert.equal(manageClicks, 0);

    act(() => {
      manageBtn.click();
    });
    assert.equal(manageClicks, 1);
  });

  it("announces failure when clipboard write rejects", async () => {
    setGlobal("navigator", {
      clipboard: {
        writeText: async () => {
          throw new Error("Permission denied");
        },
      },
    });

    act(() =>
      root.render(<WalletAddressCopyButton publicKey={STELLAR_PUBKEY} />)
    );

    const copyBtn = container.querySelector(
      '[data-testid="wallet-address-copy-button"]'
    ) as HTMLButtonElement;

    await act(async () => {
      copyBtn.click();
    });

    assert.match(container.textContent ?? "", /Copy failed/);
    assert.equal(
      container.querySelector('[data-testid="wallet-copy-status"]')
        ?.textContent,
      "Could not copy wallet address"
    );
  });

  it("supports dark and light variants and hides when publicKey is blank", async () => {
    act(() =>
      root.render(
        <WalletAddressCopyButton
          publicKey={STELLAR_PUBKEY}
          prefixChars={6}
          suffixChars={6}
          variant="light"
        />
      )
    );

    const display = container.querySelector(
      '[data-testid="wallet-address-display"]'
    ) as HTMLElement;
    const copyBtn = container.querySelector(
      '[data-testid="wallet-address-copy-button"]'
    ) as HTMLButtonElement;

    assert.equal(display.textContent, "GAAZI4...OCCWN7");

    await act(async () => {
      copyBtn.click();
    });

    assert.deepEqual(copiedValues, [STELLAR_PUBKEY]);

    act(() => root.render(<WalletAddressCopyButton publicKey="   " />));
    assert.equal(container.querySelector('[data-testid="wallet-address-copy"]'), null);
  });
});
