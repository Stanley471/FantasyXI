import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";

/**
 * Issue #639: Playwright E2E for Stellar wallet connection and simulated deposit.
 *
 * The suite runs against a real browser with the backend and Stellar RPC
 * intercepted, so it is offline and testnet-free:
 *  - a fake Freighter extension answers the wallet kit's postMessage protocol
 *    (see `installFakeFreighter`), covering the real
 *    `@creit.tech/stellar-wallets-kit` connection path;
 *  - the league/payment endpoints and Horizon are mocked, and the deposit is
 *    confirmed through the manual hash verification path (the same submit ->
 *    verify flow used when a wallet signature is unavailable). The on-chain
 *    simulation/signing logic itself is covered by the unit tests in
 *    `src/tests/sorobanSimulation.test.ts`.
 */

const LEAGUE_ID = "league-1";
const SQUAD_ID = "squad-1";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const HASH = "a".repeat(64);

const FAKE_FREIGHTER_SCRIPT = (publicKey: string) => {
  window.localStorage.setItem("token", "e2e-fake-jwt");

  // The Freighter API communicates with the extension over window.postMessage
  // using FREIGHTER_EXTERNAL_MSG_REQUEST / _RESPONSE. Answer the calls the kit
  // makes while connecting and reading the account.
  window.addEventListener("message", (event) => {
    const data = event.data as {
      source?: string;
      type?: string;
      messageId?: string;
      messagedId?: string;
    } | null;
    if (!data || data.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;

    const id = data.messageId ?? data.messagedId;
    let response: Record<string, unknown> = { apiError: null };
    switch (data.type) {
      case "REQUEST_CONNECTION_STATUS":
        response = { isConnected: true };
        break;
      case "REQUEST_PUBLIC_KEY":
      case "REQUEST_ACCESS":
        response = { publicKey };
        break;
      case "REQUEST_NETWORK_DETAILS":
        response = {
          networkDetails: {
            network: "TESTNET",
            networkName: "Futbania Stellar Network",
            networkUrl: "https://horizon-testnet.stellar.org",
            networkPassphrase: "Test SDF Network ; October 2022",
            sorobanRpcUrl: "https://soroban-testnet.stellar.org",
          },
        };
        break;
      case "REQUEST_ALLOWED_STATUS":
        response = { isAllowed: true };
        break;
      default:
        break;
    }

    window.postMessage(
      {
        source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
        messagedId: id,
        messageId: id,
        ...response,
      },
      window.location.origin
    );
  });

  // Presence of window.freighter makes the kit's isConnected() report the
  // extension as available; the postMessage responder supplies the address.
  (window as unknown as { freighter: unknown }).freighter = {};
};

interface CapturedRequests {
  submit?: { stellarTxHash?: string; stellarAddress?: string };
  verify?: { stellarTxHash?: string };
}

async function mockLeagueAndWallet(page: Page, publicKey: string): Promise<CapturedRequests> {
  const captured: CapturedRequests = {};

  await page.addInitScript(FAKE_FREIGHTER_SCRIPT, publicKey);

  await page.route("**/api/v1/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          id: "user-1",
          email: "e2e@fantasyxi.test",
          username: "e2e_manager",
          name: "E2E Manager",
        },
      }),
    });
  });

  await page.route(`**/api/v1/leagues/${LEAGUE_ID}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          id: LEAGUE_ID,
          name: "E2E Escrow League",
          entryFee: 10,
          isPrivate: false,
          creatorId: "other-user",
          status: "SOON",
        },
      }),
    });
  });

  await page.route(`**/api/v1/leagues/${LEAGUE_ID}/standings`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: [
          {
            rank: 1,
            userId: "user-1",
            username: "e2e_manager",
            squadId: SQUAD_ID,
            squadName: "My Fantasy XI",
            membershipStatus: "PENDING",
            totalPoints: 0,
            bestGameweekPoints: 0,
            gameweekScores: [],
            joinedAt: new Date().toISOString(),
          },
        ],
      }),
    });
  });

  await page.route("**/api/v1/squads/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: [
          { id: SQUAD_ID, userId: "user-1", name: "My Fantasy XI", budgetRemaining: 1000, totalPoints: 0 },
        ],
      }),
    });
  });

  await page.route(`**/api/v1/leagues/${LEAGUE_ID}/payment-requirement**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          leagueId: LEAGUE_ID,
          leagueName: "E2E Escrow League",
          entryFee: 10,
          assetCode: "USDC",
          assetIssuer: USDC_ISSUER,
          destinationAddress: "G_DESTINATION_ADDRESS_FOR_E2E",
          escrowContractId: "CB4KIK42P32SZHKG4JBDCJUV4A4KGCDN6RHOOTIFSBGZHS2IF653VOEA",
          paymentStatus: "PENDING",
        },
      }),
    });
  });

  await page.route(`**/api/v1/leagues/${LEAGUE_ID}/financial/path-payment/quote**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        message: "No XLM to USDC route is available right now.",
      }),
    });
  });

  await page.route("**/submit-payment", async (route) => {
    captured.submit = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, message: "Payment submitted" }),
    });
  });

  await page.route("**/verify-payment", async (route) => {
    captured.verify = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, message: "Payment verified" }),
    });
  });

  // TrustlineGuard reads Horizon directly; report an existing USDC trustline.
  await page.route(`**/horizon-testnet.stellar.org/accounts/${publicKey}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sequence: "1",
        balances: [
          { asset_type: "native", balance: "1000000000" },
          { asset_type: "credit", asset_code: "USDC", asset_issuer: USDC_ISSUER, balance: "0" },
        ],
      }),
    });
  });

  return captured;
}

async function openDepositModal(page: Page) {
  const payButton = page.getByRole("button", { name: /Pay .* USDC Entry Fee/i });
  await expect(payButton).toBeEnabled();
  await payButton.click();
  await expect(page.getByText("Soroban Escrow Deposit")).toBeVisible();
}

async function connectFakeFreighter(page: Page) {
  await page.getByRole("button", { name: /Connect a Stellar wallet/i }).click();
  const dialog = page.getByRole("dialog", { name: /Connect a Stellar wallet/i });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Connect", exact: true }).first().click();
  await expect(dialog).toBeHidden();
}

test.describe("Stellar wallet connection and simulated deposit (issue #639)", () => {
  test("connects a simulated Freighter wallet and enables the deposit action", async ({ page }) => {
    const publicKey = Keypair.random().publicKey();
    await mockLeagueAndWallet(page, publicKey);

    await page.goto(`/leagues/${LEAGUE_ID}`);
    await openDepositModal(page);

    await connectFakeFreighter(page);

    // The connected account is shown in the deposit modal and the trustline
    // check resolves so the deposit action is enabled.
    await expect(page.getByText(publicKey, { exact: true })).toBeVisible();
    await expect(page.getByText("USDC trustline active")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pay 10 USDC", exact: true })).toBeEnabled();
  });

  test("confirms a deposit through manual hash verification after connecting", async ({ page }) => {
    const publicKey = Keypair.random().publicKey();
    const captured = await mockLeagueAndWallet(page, publicKey);

    await page.goto(`/leagues/${LEAGUE_ID}`);
    await openDepositModal(page);
    await connectFakeFreighter(page);

    await page.getByRole("button", { name: /Advanced: Manual Hash Verification/i }).click();
    await page.locator('input[placeholder="e.g. GA..."]').fill(publicKey);
    await page.locator('input[placeholder="64-character hex transaction hash"]').fill(HASH);
    await page.getByRole("button", { name: /Verify Transaction Hash/i }).click();

    await expect(page.getByText("Deposit Confirmed!")).toBeVisible({ timeout: 15_000 });

    expect(captured.submit?.stellarTxHash).toBe(HASH);
    expect(captured.submit?.stellarAddress).toBe(publicKey);
    expect(captured.verify?.stellarTxHash).toBe(HASH);
  });
});