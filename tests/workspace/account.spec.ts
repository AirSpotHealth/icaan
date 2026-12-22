import { test, expect } from "@playwright/test";

test.beforeEach(async ({ context, request }) => {
  await request.post("http://127.0.0.1:3301/test/reset", { data: {} });
  await context.route(/https:\/\//, (route) => route.abort());
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    },
    {
      name: "icaan_refresh",
      value: "isolated-refresh-fixture",
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    },
  ]);
});

test("sign-out can retry a failed request and clears both local credentials", async ({
  page,
  context,
}) => {
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await page.route("**/api/account", (route) =>
    route.fulfill({ status: 503, json: { error: "Isolated failure" } }),
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Couldn’t sign out");
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeEnabled();
  await page.unroute("**/api/account");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toBeVisible();
  const cookies = await context.cookies();
  expect(
    cookies.filter((cookie) =>
      ["icaan_session", "icaan_refresh"].includes(cookie.name),
    ),
  ).toEqual([]);
  const state = await page.request.get("/api/account");
  expect(await state.json()).toMatchObject({ authenticated: false });
});

test("session retry screen retains an internal destination and fits small screens", async ({
  page,
}) => {
  await page.goto("/session-unavailable?returnTo=%2Fmy-readings");
  await expect(
    page.getByRole("heading", { name: "We couldn’t reconnect your account." }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/my-readings",
  );
  if (test.info().project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 568 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.goto("/session-unavailable?returnTo=https%3A%2F%2Fevil.example");
  await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/account",
  );
});

test("expired sessions renew before server-rendering and a rejected refresh clears credentials", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/my-readings");
  await expect(page.locator(".submission-list")).toBeVisible();
  expect(
    (await context.cookies()).find((c) => c.name === "icaan_refresh")?.value,
  ).toBe("rotated-fixture");
  expect(
    await (await request.get("http://127.0.0.1:3301/test/identity")).json(),
  ).toEqual({ refreshCalls: 1 });
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { refreshMode: "revoked" },
  });
  await context.addCookies([
    { name: "icaan_session", value: "expired", url: "http://127.0.0.1:3300" },
  ]);
  await page.goto("/my-readings");
  await expect(
    page.getByRole("heading", { name: "Sign in to see your readings." }),
  ).toBeVisible();
  expect(
    (await context.cookies()).some((c) =>
      ["icaan_session", "icaan_refresh"].includes(c.name),
    ),
  ).toBe(false);
});

test("identity outage preserves credentials and retries the original page", async ({
  page,
  request,
  context,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { refreshMode: "outage" },
  });
  const response = await page.goto("/my-readings");
  expect(
    (await response?.request().redirectedFrom()?.response())?.status(),
  ).toBe(303);
  await expect(page).toHaveURL(
    /\/session-unavailable\?returnTo=%2Fmy-readings$/,
  );
  await expect(
    page.getByRole("heading", { name: "We couldn’t reconnect your account." }),
  ).toBeVisible();
  expect(
    (await context.cookies()).find((c) => c.name === "icaan_refresh")?.value,
  ).toBe("isolated-refresh-fixture");
  await request.post("http://127.0.0.1:3301/test/reset", { data: {} });
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page.locator(".submission-list")).toBeVisible();
});

test("renewal preserves a review write and an outage never forwards it", async ({
  page,
  request,
}) => {
  const decision = {
    id: "00000000-0000-4000-8000-000000000001",
    subject: "11111111-1111-4111-8111-111111111111",
    decision: "published",
    note: "Isolated session test",
  };
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { refreshMode: "outage" },
  });
  const send = () =>
    page.request.post("/api/review", {
      data: decision,
      headers: { Origin: "http://127.0.0.1:3300" },
    });
  const failure = await send();
  expect(failure.status()).toBe(503);
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([]);
  await request.post("http://127.0.0.1:3301/test/reset", { data: {} });
  expect((await send()).status()).toBe(200);
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([decision]);
});

test("account checks avoid loading readings and show review access only to reviewers", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { canReview: false },
  });
  const response = await page.request.get("/api/account");
  expect(await response.json()).toMatchObject({
    authenticated: true,
    canReview: false,
  });
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(
    await (
      await request.get("http://127.0.0.1:3301/test/account-activity")
    ).json(),
  ).toEqual({ accountReads: 1, submissionReads: 0 });
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Review queue" })).toHaveCount(0);
  expect((await page.request.get("/api/review")).status()).toBe(403);
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { canReview: true },
  });
  await page.reload();
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await expect(page.getByRole("link", { name: "Review queue" })).toBeVisible();
  if (
    await page.getByRole("button", { name: "Close", exact: true }).isVisible()
  )
    await page.keyboard.press("Escape");
  await page.screenshot({
    path: `artifacts/account-signed-in-${test.info().project.name}.png`,
    fullPage: true,
  });
  if (test.info().project.name === "mobile") {
    await page.setViewportSize({ width: 320, height: 568 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
  }
});

test("an account-service outage does not pretend the user signed out", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { accountUnavailable: true },
  });
  const response = await page.request.get("/api/account");
  expect(response.status()).toBe(503);
  expect(await response.json()).not.toHaveProperty("authenticated");
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "We couldn’t reconnect your account." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toHaveCount(0);
  await request.post("http://127.0.0.1:3301/test/reset", { data: {} });
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
});

test("signup has a distinct confirmation state, locks duplicate requests and clears the password", async ({
  page,
  context,
}) => {
  await context.clearCookies();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/account");
  await page.screenshot({
    path: `artifacts/account-refined-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(page.getByLabel("Email address")).toBeFocused();
  await page.getByLabel("Email address").fill("isolated-signup@example.test");
  await page
    .getByLabel("Password", { exact: true })
    .fill("isolated-password-fixture");
  await page.getByRole("button", { name: "Show password" }).click();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const submissions: { action: string; email: string }[] = [];
  await page.route("**/api/account", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    submissions.push({ action: body.action, email: body.email });
    if (submissions.length === 1) {
      await held;
      return route.fulfill({
        status: 503,
        json: { error: "Isolated signup outage. Please retry." },
      });
    }
    return route.fulfill({
      json: { message: "Check your email to confirm your account." },
    });
  });
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(page.getByLabel("Email address")).toBeDisabled();
  await expect(page.getByLabel("Password", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeDisabled();
  await page.locator('form[aria-busy="true"]').dispatchEvent("submit");
  release();
  await expect(
    page.locator(".account-surface").getByRole("alert"),
  ).toContainText("Isolated signup outage");
  await expect(
    page.locator(".account-surface").getByRole("alert"),
  ).toBeFocused();
  expect(submissions).toHaveLength(1);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "isolated-password-fixture",
  );
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Check your email", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByText("isolated-signup@example.test", { exact: true }),
  ).toBeVisible();
  await expect(page.locator('input[name="password"]')).toHaveCount(0);
  expect(submissions).toEqual(
    Array(2).fill({ action: "signup", email: "isolated-signup@example.test" }),
  );
  expect(await (await page.request.get("/api/account")).json()).toMatchObject({
    authenticated: false,
  });
  await page.screenshot({
    path: `artifacts/account-confirmation-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Back to sign in", exact: true })
    .click();
  await expect(page.getByLabel("Email address")).toHaveValue(
    "isolated-signup@example.test",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await page
    .getByLabel("Password", { exact: true })
    .fill("different-fixture-password");
  await expect(page.getByLabel("Email address")).toHaveValue(
    "isolated-signup@example.test",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "different-fixture-password",
  );
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Use a different email", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Create your account" }),
  ).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeFocused();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  expect(errors).toEqual([]);
});

test("an incomplete sign-in response stays retryable and account controls fit narrow screens", async ({
  page,
  context,
}) => {
  await context.clearCookies();
  await page.goto("/account");
  await page.route("**/api/account", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: {} })
      : route.continue(),
  );
  await page.getByLabel("Email address").fill("isolated-signin@example.test");
  await page
    .getByLabel("Password", { exact: true })
    .fill("isolated-password-fixture");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.locator(".account-surface").getByRole("alert"),
  ).toContainText("Unable to continue");
  await expect(
    page.locator(".account-surface").getByRole("alert"),
  ).toBeFocused();
  await expect(page).toHaveURL(/\/account$/);
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    for (const name of ["Sign in", "Create account", "Continue with Google"]) {
      const button = page.getByRole("button", { name, exact: true });
      const bounds = (await button.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    }
  }
});

test("sensor approval checks origin and renews an expired session before forwarding once", async ({
  page,
  request,
}) => {
  const body = {
    deviceId: "00000000-0000-4000-8000-000000000002",
    observedAt: "2026-12-20T12:00:00Z",
  };
  const send = (origin = "http://127.0.0.1:3300") =>
    page.request.post(
      "/api/measurements/00000000-0000-4000-8000-000000000001/approval",
      { data: body, headers: { Origin: origin } },
    );
  expect((await send("https://other.example")).status()).toBe(403);
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { refreshMode: "outage" },
  });
  expect((await send()).status()).toBe(503);
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([]);
  await request.post("http://127.0.0.1:3301/test/reset", { data: {} });
  expect((await send()).status()).toBe(200);
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([body]);
});
