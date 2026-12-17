import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { LocaleProvider, useLocale } from "../context/LocaleContext";
import { LocaleSwitcher } from "../components/layout/LocaleSwitcher";
import { messages, resolveLocale, SUPPORTED_LOCALES, translate } from "../lib/i18n/messages";

let dom: JSDOM;
let root: Root;
let container: HTMLElement;
let storageMap: Map<string, string>;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function TranslationPreview() {
  const { locale, t } = useLocale();
  return (
    <div>
      <LocaleSwitcher />
      <span data-testid="active-locale">{locale}</span>
      <span data-testid="nav-players">{t("nav.players")}</span>
      <span data-testid="players-count">{t("players.showingCount", { count: 720 })}</span>
    </div>
  );
}

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  storageMap = new Map();
  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setGlobal("localStorage", {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => void storageMap.set(k, v),
    removeItem: (k: string) => void storageMap.delete(k),
  });
  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
});

describe("Multi-language i18n scaffolding and EN/ES/FR switcher (issue #655)", () => {
  it("maintains full key parity across en, es, and fr dictionaries", () => {
    const enKeys = Object.keys(messages.en).sort();
    const esKeys = Object.keys(messages.es).sort();
    const frKeys = Object.keys(messages.fr).sort();
    assert.deepEqual(esKeys, enKeys);
    assert.deepEqual(frKeys, enKeys);
    assert.equal(SUPPORTED_LOCALES.length, 3);
  });

  it("normalizes region tags and falls back to English for unsupported locales", () => {
    assert.equal(resolveLocale("en-US"), "en");
    assert.equal(resolveLocale("es-MX"), "es");
    assert.equal(resolveLocale("fr-FR"), "fr");
    assert.equal(resolveLocale("de-DE"), "en");
    assert.equal(resolveLocale(null), "en");
  });

  it("interpolates template parameters cleanly", () => {
    assert.equal(translate("en", "players.showingCount", { count: 720 }), "Showing 720 players");
    assert.equal(translate("es", "players.showingCount", { count: 720 }), "Mostrando 720 jugadores");
    assert.equal(translate("fr", "players.showingCount", { count: 720 }), "Affichage de 720 joueurs");
  });

  it("switches locales via LocaleSwitcher, updates <html lang>, and persists to localStorage", async () => {
    await act(async () => {
      root.render(
        <LocaleProvider>
          <TranslationPreview />
        </LocaleProvider>
      );
    });

    const select = container.querySelector('[data-testid="locale-switcher"]') as HTMLSelectElement;
    assert.equal(select.value, "en");
    assert.equal(container.querySelector('[data-testid="nav-players"]')?.textContent, "Players");

    await act(async () => {
      select.value = "es";
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });

    assert.equal(container.querySelector('[data-testid="active-locale"]')?.textContent, "es");
    assert.equal(container.querySelector('[data-testid="nav-players"]')?.textContent, "Jugadores");
    assert.equal(dom.window.document.documentElement.lang, "es");
    assert.equal(storageMap.get("fxi:locale"), "es");

    await act(async () => {
      select.value = "fr";
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });

    assert.equal(container.querySelector('[data-testid="active-locale"]')?.textContent, "fr");
    assert.equal(container.querySelector('[data-testid="nav-players"]')?.textContent, "Joueurs");
    assert.equal(dom.window.document.documentElement.lang, "fr");
    assert.equal(storageMap.get("fxi:locale"), "fr");
  });
});
