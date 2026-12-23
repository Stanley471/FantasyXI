import "./testSupport/jsdomBootstrap";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Networks } from "@stellar/stellar-sdk";
import {
  isDevModeEnvironment,
  resolveStellarEnvironment,
} from "../lib/stellar/networkEnvironment";
import { StellarEnvironmentBadge } from "../components/stellar/StellarEnvironmentBadge";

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

describe("resolveStellarEnvironment (#691)", () => {
  it("detects dev mode strictly from NODE_ENV unless explicitly overridden", () => {
    assert.equal(isDevModeEnvironment({ nodeEnv: "development" }), true);
    assert.equal(isDevModeEnvironment({ nodeEnv: "production" }), false);
    assert.equal(isDevModeEnvironment({ nodeEnv: "test" }), false);
    assert.equal(
      isDevModeEnvironment({ nodeEnv: "production", forceShowBadge: "true" }),
      true
    );
    assert.equal(
      isDevModeEnvironment({ nodeEnv: "development", forceShowBadge: "false" }),
      false
    );
  });

  it("defaults safely to Stellar Testnet when no network variables are configured", () => {
    const info = resolveStellarEnvironment({
      nodeEnv: "development",
      network: "",
      networkPassphrase: "",
      horizonUrl: "",
      sorobanRpcUrl: "",
    });
    assert.equal(info.network, "testnet");
    assert.equal(info.label, "Testnet");
    assert.equal(info.fullLabel, "Stellar Testnet");
    assert.equal(info.isDevMode, true);
    assert.equal(info.hasConfigMismatch, false);
    assert.equal(info.mismatchDetails, null);
  });

  it("resolves Stellar Mainnet from explicit network or public passphrase", () => {
    const byNetwork = resolveStellarEnvironment({
      nodeEnv: "development",
      network: "mainnet",
      networkPassphrase: Networks.PUBLIC,
      horizonUrl: "https://horizon.stellar.org",
      sorobanRpcUrl: "https://mainnet.sorobanrpc.com",
    });
    assert.equal(byNetwork.network, "mainnet");
    assert.equal(byNetwork.fullLabel, "Stellar Mainnet");
    assert.equal(byNetwork.hasConfigMismatch, false);

    const byPublicAlias = resolveStellarEnvironment({
      nodeEnv: "development",
      network: "PUBLIC",
      networkPassphrase: "",
      horizonUrl: "",
      sorobanRpcUrl: "",
    });
    assert.equal(byPublicAlias.network, "mainnet");
  });

  it("flags a configuration mismatch and defaults safely to Mainnet warning when passphrase is PUBLIC", () => {
    const info = resolveStellarEnvironment({
      nodeEnv: "development",
      network: "testnet",
      networkPassphrase: Networks.PUBLIC,
      horizonUrl: "https://horizon-testnet.stellar.org",
      sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    });
    assert.equal(info.network, "mainnet");
    assert.equal(info.hasConfigMismatch, true);
    assert.match(info.mismatchDetails ?? "", /Conflicting Stellar env settings/);
  });
});

describe("StellarEnvironmentBadge (#691)", () => {
  it("renders nothing outside Dev mode (production)", () => {
    act(() =>
      root.render(
        <StellarEnvironmentBadge
          environment={{
            nodeEnv: "production",
            network: "testnet",
            networkPassphrase: Networks.TESTNET,
            horizonUrl: "https://horizon-testnet.stellar.org",
            sorobanRpcUrl: "https://soroban-testnet.stellar.org",
          }}
        />
      )
    );
    assert.equal(container.querySelector('[data-testid="stellar-env-badge"]'), null);
  });

  it("renders a distinct Testnet Dev badge and toggles public endpoint details", () => {
    act(() =>
      root.render(
        <StellarEnvironmentBadge
          environment={{
            nodeEnv: "development",
            network: "testnet",
            networkPassphrase: Networks.TESTNET,
            horizonUrl: "https://horizon-testnet.stellar.org",
            sorobanRpcUrl: "https://soroban-testnet.stellar.org",
          }}
        />
      )
    );

    const badge = container.querySelector(
      '[data-testid="stellar-env-badge"]'
    ) as HTMLButtonElement;
    assert.ok(badge);
    assert.equal(badge.getAttribute("data-stellar-network"), "testnet");
    assert.equal(badge.getAttribute("data-config-mismatch"), "false");
    assert.match(badge.textContent ?? "", /DEV/);
    assert.match(badge.textContent ?? "", /Testnet/i);
    assert.match(badge.className, /amber/);

    // Details dialog is closed initially
    assert.equal(container.querySelector('[data-testid="stellar-env-details"]'), null);

    act(() => {
      badge.click();
    });

    const details = container.querySelector('[data-testid="stellar-env-details"]');
    assert.ok(details);
    assert.match(details?.textContent ?? "", /https:\/\/horizon-testnet\.stellar\.org/);
    assert.match(details?.textContent ?? "", /https:\/\/soroban-testnet\.stellar\.org/);
    assert.equal(container.querySelector('[data-testid="stellar-env-mainnet-warning"]'), null);
  });

  it("renders a high-visibility Mainnet warning badge and mismatch alert in Dev mode", () => {
    act(() =>
      root.render(
        <StellarEnvironmentBadge
          environment={{
            nodeEnv: "development",
            network: "testnet",
            networkPassphrase: Networks.PUBLIC,
            horizonUrl: "https://horizon-testnet.stellar.org",
            sorobanRpcUrl: "https://soroban-testnet.stellar.org",
          }}
        />
      )
    );

    const badge = container.querySelector(
      '[data-testid="stellar-env-badge"]'
    ) as HTMLButtonElement;
    assert.ok(badge);
    assert.equal(badge.getAttribute("data-stellar-network"), "mainnet");
    assert.equal(badge.getAttribute("data-config-mismatch"), "true");
    assert.match(badge.textContent ?? "", /Mainnet/i);
    assert.match(badge.className, /rose/);

    act(() => {
      badge.click();
    });

    assert.ok(container.querySelector('[data-testid="stellar-env-mainnet-warning"]'));
    assert.ok(container.querySelector('[data-testid="stellar-env-mismatch-warning"]'));
  });
});
