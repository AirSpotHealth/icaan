import { test, expect } from "@playwright/test";
const fixture = "http://127.0.0.1:3301";
// Only the local provider certificate is self-signed; all external HTTPS is blocked.
test.use({ ignoreHTTPSErrors: true });
test.beforeEach(async ({ context, request }) => {
  await request.post(`${fixture}/test/reset`, { data: { canReview: false } });
  await context.route(/https:\/\//, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
});
test("cross-site Google callback renders the signed-in account on its first landing", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/account");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByText("Isolated OAuth fixture")).toBeVisible();
  await page.getByRole("link", { name: "Continue to ICAAN" }).click();
  await expect(
    page.getByRole("heading", { name: "Your account", exact: true }),
  ).toBeVisible();
  expect(page.url()).toBe("http://127.0.0.1:3300/account?done=1");
  const cookies = await context.cookies();
  expect(cookies.filter((c) => c.name.startsWith("icaan_oauth_"))).toHaveLength(
    0,
  );
  expect(cookies.find((c) => c.name === "icaan_session")).toMatchObject({
    httpOnly: true,
  });
  expect(
    await (await request.get(`${fixture}/test/oauth`)).json(),
  ).toHaveProperty("exchanges", 1);
  const csrf = await page.request.post("/api/account", {
    headers: { origin: "http://google.fixture.test" },
    data: { action: "signout" },
  });
  expect(csrf.status()).toBe(403);
  expect(await (await page.request.get("/api/account")).json()).toHaveProperty(
    "authenticated",
    true,
  );
});
test("an unbound callback cannot erase a pending Google sign-in", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/account");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByText("Isolated OAuth fixture")).toBeVisible();
  const state = await (await request.get(`${fixture}/test/oauth`)).json();
  await page.goto("/api/account/google/callback?code=wrong&nonce=wrong");
  expect(
    (await context.cookies()).filter((c) => c.name.startsWith("icaan_oauth_")),
  ).toHaveLength(2);
  expect(
    await (await request.get(`${fixture}/test/oauth`)).json(),
  ).toHaveProperty("exchanges", 0);
  const callback = new URL(state.callback);
  callback.searchParams.set("code", "isolated-oauth-code");
  await page.goto(callback.toString());
  await expect(
    page.getByRole("heading", { name: "Your account", exact: true }),
  ).toBeVisible();
  await page.goto(callback.toString());
  expect(
    await (await request.get(`${fixture}/test/oauth`)).json(),
  ).toHaveProperty("exchanges", 1);
});
test("Google popup returns to the preserved reading and submits it once", async ({
  page,
  context,
  request,
}) => {
  // All map traffic is isolated; no paid provider or real local sensor API calls.
  await context.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await context.route("**/api/v1/map/**", (route) =>
    new URL(route.request().url()).pathname.includes("/tiles/")
      ? route.fulfill({
          contentType: "application/vnd.mapbox-vector-tile",
          body: Buffer.alloc(0),
        })
      : route.fulfill({ json: { revision: 0, points: [] } }),
  );
  await context.routeWebSocket("**/api/v1/live?*", (socket) =>
    socket.send(
      JSON.stringify({ type: "snapshot", revision: 0, count: 0, points: [] }),
    ),
  );
  const original =
    "/contribute?lat=-33.88&lng=151.2&name=Isolated%20OAuth%20reading";
  await page.goto(original);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CO₂ reading").fill("825");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Send reading", exact: true }),
  ).toBeVisible();
  const popupPromise = context.waitForEvent("page");
  await dialog.getByRole("button", { name: "Continue with Google" }).click();
  const popup = await popupPromise;
  await expect(popup.getByText("Isolated OAuth fixture")).toBeVisible();
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await popup.getByRole("link", { name: "Continue to ICAAN" }).click();
  await expect(
    popup.getByRole("heading", { name: "Your account", exact: true }),
  ).toBeVisible();
  await page.bringToFront();
  // The explicit return action covers browsers that do not deliver headless focus events.
  const returned = dialog.getByRole("button", { name: "I’ve signed in" });
  if (await returned.isVisible()) await returned.click();
  await expect(
    dialog.getByRole("heading", { name: "Reading submitted" }),
  ).toBeVisible();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
    original,
  );
  const state = await (await request.get(`${fixture}/test/oauth`)).json();
  expect(state.submittedReadings).toHaveLength(1);
  expect(state.submittedReadings[0]).toMatchObject({
    name: "Isolated OAuth reading",
    co2: 825,
    latitude: -33.88,
    longitude: 151.2,
  });
  expect(await page.locator(".mapboxgl-map").count()).toBe(1);
});
