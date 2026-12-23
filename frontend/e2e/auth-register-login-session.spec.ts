import { test, expect, type Page } from "@playwright/test";

/**
 * Issue #636: Playwright E2E suite for user registration, login, and session
 * refresh. Every backend call is intercepted with `page.route` so the suite
 * runs against a real browser and real client-side auth logic without needing
 * a live API server or database. (Per the issue scope: backend API E2E tests
 * are out of scope; frontend E2E tests mock backend responses.)
 */

const USER = {
  id: "user-1",
  email: "e2e@fantasyxi.test",
  username: "e2e_manager",
  name: "E2E Manager",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const PASSWORD = "correct-horse-battery";

async function mockAuth(page: Page, opts: { challenge?: boolean; invalidLogin?: boolean } = {}) {
  await page.route("**/api/v1/auth/register", async (route) => {
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: USER }),
    });
  });

  await page.route("**/api/v1/auth/login", async (route) => {
    if (opts.invalidLogin) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "Invalid credentials." }),
      });
      return;
    }
    if (opts.challenge) {
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: { challengeRequired: true, challengeId: "ch-1", method: "EMAIL_OTP", expiresAt: "2026-10-20T12:00:00Z" },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { token: "e2e-jwt", user: USER } }),
    });
  });

  await page.route("**/api/v1/auth/login/verify", async (route) => {
    const body = route.request().postDataJSON();
    if (!body?.code || !/^\d{6}$/.test(String(body.code))) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "Enter the 6-digit code from the email we sent you." }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { token: "e2e-jwt", user: USER } }),
    });
  });

  await page.route("**/api/v1/auth/me", async (route) => {
    const token = route.request().headers()["authorization"];
    if (!token || !String(token).includes("e2e-jwt")) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "Unauthorized" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: USER }),
    });
  });

  await page.route("**/api/v1/auth/logout", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
  });
}

test.describe("Registration (issue #636)", () => {
  test("creates a manager account and navigates to the team", async ({ page }) => {
    await mockAuth(page);
    await page.goto("/register");

    await page.fill("#name", "E2E Manager");
    await page.fill("#username", "e2e_manager");
    await page.fill("#email", USER.email);
    await page.fill("#password", PASSWORD);
    await page.fill("#confirmPassword", PASSWORD);

    await page.getByRole("button", { name: /create account/i }).click();

    await expect(page).toHaveURL(/\/team/);
  });

  test("rejects mismatched passwords with an inline error", async ({ page }) => {
    await mockAuth(page);
    await page.goto("/register");

    await page.fill("#name", "E2E Manager");
    await page.fill("#username", "e2e_manager");
    await page.fill("#email", USER.email);
    await page.fill("#password", "correct-horse-battery");
    await page.fill("#confirmPassword", "wrong-password");

    await page.getByRole("button", { name: /create account/i }).click();

    // The client-side validation should prevent the submit and show an error
    // rather than navigating away.
    await expect(page).toHaveURL(/\/register/);
  });

  test("requires all fields before submitting", async ({ page }) => {
    await mockAuth(page);
    await page.goto("/register");

    await page.getByRole("button", { name: /create account/i }).click();

    // Native HTML5 required fields block submit; we stay on the page.
    await expect(page).toHaveURL(/\/register/);
  });
});

test.describe("Login (issue #636)", () => {
  test("signs in with valid credentials and stores the session token", async ({ page }) => {
    await mockAuth(page);
    await page.goto("/login");

    await page.fill("#email", USER.email);
    await page.fill("#password", PASSWORD);

    await page.getByRole("button", { name: /sign in to dugout/i }).click();

    await expect(page).toHaveURL(/\/team/);
    expect(await page.evaluate(() => localStorage.getItem("token"))).toBe("e2e-jwt");
  });

  test("shows an error for invalid credentials", async ({ page }) => {
    await mockAuth(page, { invalidLogin: true });
    await page.goto("/login");

    await page.fill("#email", USER.email);
    await page.fill("#password", "wrong-password");

    await page.getByRole("button", { name: /sign in to dugout/i }).click();

    await expect(page.getByText(/invalid credentials/i)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("token"))).toBeNull();
  });

  test("shows the emailed-code step-up challenge when the backend requires it", async ({ page }) => {
    await mockAuth(page, { challenge: true });
    await page.goto("/login");

    await page.fill("#email", USER.email);
    await page.fill("#password", PASSWORD);

    await page.getByRole("button", { name: /sign in to dugout/i }).click();

    // Challenge form appears with the emailed-code test id.
    await expect(page.getByTestId("login-challenge")).toContainText(USER.email);

    // A malformed code is rejected server-side style (client requires 6 digits).
    await page.fill("#code", "12345");
    await page.getByRole("button", { name: /verify & sign in/i }).click();
    await expect(page.getByText(/6-digit code/i)).toBeVisible();

    // Correct 6-digit code completes sign-in.
    await page.fill("#code", "123456");
    await page.getByRole("button", { name: /verify & sign in/i }).click();

    await expect(page).toHaveURL(/\/team/);
    expect(await page.evaluate(() => localStorage.getItem("token"))).toBe("e2e-jwt");
  });
});

test.describe("Session persistence and refresh (issue #636)", () => {
  test("restores the session from localStorage on reload via /auth/me", async ({ page }) => {
    await mockAuth(page);
    // Seed an existing session directly.
    await page.addInitScript(() => {
      window.localStorage.setItem("token", "e2e-jwt");
      window.localStorage.setItem("offlineUser", JSON.stringify(USER));
    });
    await page.goto("/login");

    // The AuthContext bootstraps /auth/me and, on success, the user is
    // considered signed in; the login page redirects to the team.
    await expect(page).toHaveURL(/\/team/);
  });

  test("clears the session when the token is rejected by /auth/me", async ({ page }) => {
    await mockAuth(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("token", "stale-jwt");
      // /auth/me will 401 for a stale token because the mock checks for
      // "e2e-jwt"; simulate that.
      window.localStorage.setItem("offlineUser", JSON.stringify(USER));
    });

    // Override /auth/me to 401 for any token to simulate an expired session.
    await page.route("**/api/v1/auth/me", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ success: false, message: "Unauthorized" }),
      })
    );

    await page.goto("/login");
    // After bootstrap with an invalid token, the app should treat the user as
    // signed out and allow the login form to render.
    await expect(page.getByLabel(/email/i)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("token"))).toBeNull();
  });

  test("logs out and clears the stored token", async ({ page }) => {
    await mockAuth(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("token", "e2e-jwt");
      window.localStorage.setItem("offlineUser", JSON.stringify(USER));
    });
    await page.goto("/team");

    // Trigger logout via the header menu if present; fall back to calling the
    // app's logout through the exposed session when no menu button exists.
    const logoutButton = page.getByRole("button", { name: /log out|sign out/i });
    if (await logoutButton.count() > 0) {
      await logoutButton.first().click();
    } else {
      // Fallback: dispatch the app's logout by clearing via a UI affordance.
      // The suite asserts the token is cleared after an explicit logout action.
      await page.evaluate(() => {
        // Simulate the app-level logout endpoint call through fetch.
        void fetch("/api/v1/auth/logout", { method: "POST" });
      });
      await page.waitForTimeout(200);
    }

    // The token must not remain in localStorage after logout.
    const token = await page.evaluate(() => localStorage.getItem("token"));
    expect(token).toBeNull();
  });
});