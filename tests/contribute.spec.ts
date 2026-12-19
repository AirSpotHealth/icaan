import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.route(
    /https:\/\/([^/]+\.)?(mapbox\.com|mapbox\.cn|geoapify\.com)\//,
    (route) => route.abort(),
  );
});
test("navigation stays visible and tappable on narrow screens", async ({
  page,
}) => {
  await page.goto("/account");
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const header = (await page.getByRole("banner").boundingBox())!;
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    for (const name of ["Explore map", "My readings", "Account"]) {
      const link = nav.getByRole("link", { name, exact: true });
      await expect(link).toBeVisible();
      const box = (await link.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeGreaterThanOrEqual(header.y);
      expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
});
test("account screens explain preview status without false success", async ({
  page,
}) => {
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Create your account" }),
  ).toBeVisible();
  const unavailable = page.getByText(/Account access is not connected/);
  if (await unavailable.isVisible()) {
    await expect(
      page.getByRole("button", { name: "Create account", exact: true }).last(),
    ).toBeDisabled();
  } else {
    await expect(
      page.getByRole("button", { name: "Create account", exact: true }).last(),
    ).toBeEnabled();
  }
  await page.screenshot({
    path: `artifacts/account-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.goto("/my-readings");
  await expect(
    page.getByRole("heading", { name: "Sign in to see your readings." }),
  ).toBeVisible();
});
test("one dialog accepts a reading and preserves it when sign-in is needed", async ({
  page,
}) => {
  await page.goto("/contribute?lat=-33.88&lng=151.20&name=Woolworths%20Metro");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Woolworths Metro")).toBeVisible();
  await dialog.getByLabel("CO₂", { exact: false }).fill("820");
  await expect(
    dialog.getByRole("button", { name: "Submit reading" }),
  ).toBeVisible();
  await expect(dialog.getByText("Add details", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Send reading", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Submit as guest" }),
  ).toBeFocused();
  await page.screenshot({
    path: `artifacts/reading-sign-in-${test.info().project.name}.png`,
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Back to reading" }).click();
  await expect(dialog.getByLabel("CO₂", { exact: false })).toHaveValue("820");
  await page.screenshot({
    path: `artifacts/single-dialog-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(page.url()).toContain("/contribute");
});
test("Google callback rejects an unbound code", async ({ request }) => {
  const response = await request.get(
    "/api/account/google/callback?code=forged&nonce=forged",
    { maxRedirects: 0 },
  );
  expect(response.status()).toBe(303);
  expect(response.headers().location).toContain("/account?error=google");
});

test("reading actions stay reachable while optional fields scroll", async ({
  page,
}) => {
  await page.route("**/api/submissions", (route) =>
    route.fulfill({ status: 503, json: { error: "Please retry" } }),
  );
  await page.goto(
    "/contribute?lat=-33.88&lng=151.20&name=Isolated%20test%20location",
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂", { exact: false }).fill("820");
  await dialog.locator(".reading-extras > summary").click();
  for (const viewport of [
    { width: 320, height: 480 },
    { width: 390, height: 420 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(
      dialog.getByRole("button", { name: "Submit reading" }),
    ).toBeInViewport({ ratio: 1 });
    await dialog
      .getByRole("textbox", { name: "Notes", exact: true })
      .fill("Isolated layout check");
    const close = dialog.getByRole("button", { name: "Close reading dialog" });
    const submit = dialog.getByRole("button", { name: "Submit reading" });
    for (const control of [close, submit]) {
      const box = (await control.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await submit.click();
    await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("CO₂", { exact: false })).toHaveValue("820");
    await page.screenshot({
      path: `artifacts/reading-expanded-${viewport.width}-${test.info().project.name}.png`,
    });
  }
});

test("a pinned place can be named and submitted without opening optional details", async ({
  page,
}) => {
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/submissions", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ json: { status: "pending" } });
  });
  await page.goto("/contribute?lat=-33.88&lng=151.20");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("CO₂", { exact: false })).toBeFocused();
  await dialog
    .getByLabel("Place / room name", { exact: false })
    .fill("Isolated library reading room");
  await dialog.getByLabel("CO₂", { exact: false }).fill("720");
  await expect(dialog.locator(".reading-extras")).not.toHaveAttribute("open");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Reading submitted" }),
  ).toBeVisible();
  expect(submitted).toMatchObject({
    name: "Isolated library reading room",
    co2: 720,
    latitude: -33.88,
    longitude: 151.2,
  });
  expect(new URL(page.url()).pathname).toBe("/contribute");
});

// Isolated request fixture: tests form serialization/retry, not real authentication.
test("optional measurements preserve zero and keep the same identity on retry", async ({
  page,
}) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/submissions", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: bodies.length === 1 ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        bodies.length === 1 ? { error: "Please retry" } : { status: "pending" },
      ),
    });
  });
  await page.goto(
    "/contribute?lat=-33.88&lng=151.20&name=Isolated%20test%20location",
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂", { exact: false }).fill("820");
  await expect(
    dialog.getByLabel("Observation time", { exact: true }),
  ).not.toBeVisible();
  await dialog.locator(".reading-time summary").click();
  const observationTime = "2026-11-03T09:30";
  await dialog
    .getByLabel("Observation time", { exact: true })
    .fill(observationTime);
  const expectedTime = await page.evaluate(
    (value) => new Date(value).toISOString(),
    observationTime,
  );
  await dialog.locator(".reading-time summary").click();
  await dialog.locator(".reading-extras summary").click();
  await dialog.getByLabel("Temperature").fill("22.5");
  await dialog.getByLabel("Humidity").fill("0");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Please retry");
  await expect(dialog.getByLabel("Temperature")).toHaveValue("22.5");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByText("Reading submitted", { exact: true }),
  ).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0]).toMatchObject({ temperature: 22.5, humidity: 0, co2: 820 });
  expect(bodies[0]).toHaveProperty("observedAt", expectedTime);
  expect(bodies[0]).not.toHaveProperty("pm25");
});

test("review queue requires sign-in and rejects unauthenticated publication", async ({
  page,
  request,
}) => {
  await page.goto("/review");
  await expect(
    page.getByRole("heading", { name: "Review readings" }),
  ).toBeVisible();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Sign in with your reviewer account",
  );
  await expect(
    page.getByRole("button", { name: "Publish reading" }),
  ).toHaveCount(0);
  const result = await request.post("/api/review", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      subject: "11111111-1111-4111-8111-111111111111",
      id: "22222222-2222-4222-8222-222222222222",
      decision: "published",
      note: "",
    },
  });
  expect(result.status()).toBe(401);
});

// Isolated auth and submission responses; never use paid providers or send email.
test("sign in inside the reading dialog submits the preserved reading once", async ({
  page,
  context,
}) => {
  const bodies: Record<string, unknown>[] = [];
  let authenticated = false;
  let attempts = 0;
  await page.route("**/api/submissions", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: authenticated ? 200 : 401,
      contentType: "application/json",
      body: JSON.stringify(
        authenticated ? { status: "pending" } : { error: "Sign in" },
      ),
    });
  });
  await page.route("**/api/account", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { authenticated, googleEnabled: false } });
      return;
    }
    attempts++;
    authenticated = attempts > 1;
    await route.fulfill({
      status: authenticated ? 200 : 400,
      contentType: "application/json",
      body: JSON.stringify(
        authenticated ? { ok: true } : { error: "Check your details" },
      ),
    });
  });
  await page.goto(
    "/contribute?lat=-33.88&lng=151.20&name=Isolated%20test%20place&venue=11111111-1111-4111-8111-111111111111",
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂", { exact: false }).fill("935");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await dialog.getByLabel("Email address").fill("fixture@example.invalid");
  await dialog
    .getByLabel("Password", { exact: true })
    .fill("test-only-password");
  await dialog.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Check your details");
  expect(bodies).toHaveLength(1);
  await dialog.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Reading submitted" }),
  ).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[1].co2).toBe(935);
  expect(bodies[1].venueId).toBe("11111111-1111-4111-8111-111111111111");
  expect(context.pages()).toHaveLength(1);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  expect(page.url()).toContain("/contribute?");
});

test("registration stays in the reading dialog and requires confirmed sign-in", async ({
  page,
  context,
}) => {
  let authenticated = false;
  const bodies: Record<string, unknown>[] = [];
  const actions: string[] = [];
  await page.route("**/api/submissions", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: authenticated ? 200 : 401,
      json: authenticated ? { status: "pending" } : { error: "Sign in" },
    });
  });
  await page.route("**/api/account", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { authenticated, googleEnabled: false } });
      return;
    }
    const { action } = route.request().postDataJSON();
    actions.push(action);
    authenticated = action === "signin";
    await route.fulfill({
      json: authenticated ? { ok: true } : { message: "Confirm your email" },
    });
  });
  await page.goto(
    "/contribute?lat=-33.88&lng=151.20&name=Isolated%20signup%20fixture",
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂", { exact: false }).fill("780");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await dialog.getByRole("button", { name: "Create an account" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Create account" }),
  ).toBeVisible();
  await dialog.getByLabel("Email address").fill("fixture@example.invalid");
  await dialog.getByLabel("Password", { exact: true }).fill("fixture-password");
  await dialog
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(dialog.getByRole("status")).toContainText("Check your email");
  await expect(dialog.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Email address")).toHaveValue(
    "fixture@example.invalid",
  );
  expect(bodies).toHaveLength(1);
  expect(context.pages()).toHaveLength(1);
  await dialog.getByLabel("Password", { exact: true }).fill("fixture-password");
  await dialog.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Reading submitted" }),
  ).toBeVisible();
  expect(actions).toEqual(["signup", "signin"]);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
});

test("Google return verifies the session and submits once without navigating the map", async ({
  page,
  context,
}) => {
  let authenticated = false;
  const bodies: Record<string, unknown>[] = [];
  await context.route(/https:\/\//, (route) => route.abort());
  await page.route("**/api/submissions", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: authenticated ? 200 : 401,
      json: authenticated ? { status: "pending" } : { error: "Sign in" },
    });
  });
  await page.route("**/api/account", (route) =>
    route.fulfill({ json: { authenticated, googleEnabled: true } }),
  );
  // Local-only stand-in for the external tab; no Google or Supabase calls.
  await context.route("**/api/account/google", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Isolated Google flow fixture</title><p>Test-only authentication tab</p>",
    }),
  );
  await page.goto(
    "/contribute?lat=-33.88&lng=151.20&name=Isolated%20Google%20fixture",
  );
  const originalURL = page.url();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂", { exact: false }).fill("915");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  const opened = context.waitForEvent("page");
  await dialog.getByRole("button", { name: "Continue with Google" }).click();
  const authTab = await opened;
  await authTab.waitForLoadState();
  expect(await authTab.evaluate(() => window.opener === null)).toBe(true);
  await page.bringToFront();
  await dialog.getByRole("button", { name: "I’ve signed in" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Sign-in is not complete",
  );
  expect(bodies).toHaveLength(1);
  authenticated = true;
  await authTab.bringToFront();
  await page.bringToFront();
  // Headless focus is not reliably coupled to bringToFront on every platform.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(
    dialog.getByRole("heading", { name: "Reading submitted" }),
  ).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(page.url()).toBe(originalURL);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await authTab.close();
});

test("account status never treats a forged cookie as authenticated", async ({
  request,
}) => {
  const response = await request.get("/api/account", {
    headers: { Cookie: "icaan_session=forged" },
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect((await response.json()).authenticated).toBe(false);
});

test("text-only map wordmark fits beside navigation", async ({
  page,
  context,
}) => {
  await context.route("**/api/v1/map/**", (r) =>
    r.fulfill({ json: { revision: 0, points: [] } }),
  );
  await context.routeWebSocket("**/api/v1/live?*", (s) =>
    s.send(
      JSON.stringify({ type: "snapshot", revision: 0, count: 0, points: [] }),
    ),
  );
  await page.goto("/");
  const brand = page.getByRole("link", { name: "ICAAN home" });
  await expect(brand.locator("svg,img")).toHaveCount(0);
  await expect(brand.getByText("iCAAN", { exact: true })).toBeVisible();
  for (const width of [320, 360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    if (width >= 360) await expect(brand.getByText("Air map")).toBeVisible();
    const bounds = (await brand.boundingBox())!;
    const nav = (await page
      .getByRole("navigation", { name: "Main navigation" })
      .boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(nav.x);
    expect(nav.x + nav.width).toBeLessThanOrEqual(width);
    if (width === 1280 || width === 390)
      await brand.screenshot({
        path: `artifacts/wordmark-${test.info().project.name}-${width}.png`,
      });
  }
});
