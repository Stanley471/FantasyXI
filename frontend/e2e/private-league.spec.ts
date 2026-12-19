import { expect, test, type Page } from "@playwright/test";

const user = {
  id: "user-e2e",
  email: "e2e@fantasyxi.test",
  username: "e2e_manager",
  name: "E2E Manager",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const squad = [{ id: "squad-e2e", name: "E2E Squad", totalPoints: 0 }];

async function installPrivateLeagueFixtures(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("token", "e2e-private-league"));
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: user }) }),
  );
  await page.route("**/api/v1/squads/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: squad }) }),
  );
  await page.route("**/api/v1/gameweeks", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: [1, 2, 3, 4, 5].map((id) => ({ id, name: `GW${id}`, deadline: "2026-01-10T12:00:00.000Z", isCurrent: id === 1 })),
      }),
    }),
  );
  await page.route("**/api/v1/leagues/invitations/e2e-token", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          league: {
            id: "league-e2e",
            name: "Private E2E League",
            description: "Invitation-only test league",
            entryFee: 0,
            prizePool: 0,
            maxMembers: 10,
            currentMembers: 1,
            status: "UPCOMING",
            scoringType: "CLASSIC",
            creator: { id: "creator", username: "commissioner" },
            startGameweek: { id: 1, name: "GW1", deadline: "2026-01-10T12:00:00.000Z" },
            endGameweek: { id: 5, name: "GW5", deadline: "2026-02-10T12:00:00.000Z" },
          },
          expiresAt: "2027-01-01T00:00:00.000Z",
        },
      }),
    }),
  );
}

test("private league can be created with invitation-only visibility", async ({ page }) => {
  await installPrivateLeagueFixtures(page);
  let createPayload: Record<string, unknown> | undefined;
  await page.route("**/api/v1/leagues", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    createPayload = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { id: "league-created" } }),
    });
  });

  await page.goto("/leagues/create");
  await page.getByTestId("league-name").fill("Private E2E League");
  await page.getByTestId("private-league-toggle").check();
  await page.getByRole("button", { name: "Deploy League & Escrow" }).click();
  await expect.poll(() => createPayload?.isPrivate).toBe(true);
  await expect(page).toHaveURL(/\/leagues\/league-created$/);
});

test("private league invitation can be accepted with a selected squad", async ({ page }) => {
  await installPrivateLeagueFixtures(page);
  let acceptedPayload: unknown;
  await page.route("**/api/v1/leagues/invitations/e2e-token/accept", async (route) => {
    acceptedPayload = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
  });

  await page.goto("/leagues/invite/e2e-token");
  await expect(page.getByTestId("private-league-invitation")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Private E2E League" })).toBeVisible();
  await page.getByTestId("accept-invitation").click();
  await expect.poll(() => acceptedPayload).toEqual({ squadId: "squad-e2e" });
  await expect(page).toHaveURL(/\/leagues\/league-e2e$/);
});

test("private league invitation layout produces a visual regression artifact", async ({ page }, testInfo) => {
  await installPrivateLeagueFixtures(page);
  await page.goto("/leagues/invite/e2e-token");
  await expect(page.getByTestId("private-league-invitation")).toBeVisible();
  const screenshot = await page.screenshot({
    path: testInfo.outputPath("private-league-invitation.png"),
    fullPage: true,
    animations: "disabled",
  });
  // Keep the screenshot in CI artifacts so reviewers can compare runs even
  // when the test is executed on a clean checkout without committed baselines.
  expect(screenshot.byteLength).toBeGreaterThan(1_000);
});
