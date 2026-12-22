import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
const api = process.env.ICAAN_BROWSER_API;
const fixture = "http://127.0.0.1:3301";
const origin = "http://127.0.0.1:3300";
test.skip(!api, "Run via python3 scripts/participation.py");
test.use({ ignoreHTTPSErrors: true });
test.beforeEach(async ({ context, request }) => {
  await request.post(fixture + "/test/reset", { data: {} });
  await context.route("**/*", (r) =>
    ["127.0.0.1", "localhost"].includes(new URL(r.request().url()).hostname)
      ? r.continue()
      : r.abort(),
  );
  await context.route("https://api.mapbox.com/styles/v1/**", (r) =>
    r.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await context.route("**/api/v1/map/**", (r) =>
    r.request().url().includes("/tiles/")
      ? r.fulfill({ body: Buffer.alloc(0) })
      : r.fulfill({ json: { revision: 0, points: [] } }),
  );
  await context.routeWebSocket("**/api/v1/live?*", (s) =>
    s.send(
      JSON.stringify({ type: "snapshot", revision: 0, count: 0, points: [] }),
    ),
  );
});
async function login(page: Page, role = "participant") {
  await page.context().clearCookies();
  await page.context().addCookies([
    {
      name: "icaan_session",
      value: "isolated-" + role,
      url: origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
}
async function enter(page: Page, name: string) {
  await page.goto(
    "/contribute?lat=-33.88&lng=151.2&name=" + encodeURIComponent(name),
  );
  return page.getByRole("dialog");
}
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const password = "isolated-passphrase";
async function startApplication(page: Page) {
  const name = page.getByLabel("Organization name");
  const another = button(page, "Register another organization");
  await expect(name.or(another)).toBeVisible();
  if (await another.isVisible()) await another.click();
  await expect(name).toBeVisible();
}
test("email signup, confirmation required, then returns to organization", async ({
  page,
  request,
}) => {
  await page.goto("/organizations");
  await page
    .getByRole("link", { name: "Sign in or create an account" })
    .click();
  await button(page, "Create account").click();
  await page.getByLabel("Email address").fill("participant@example.test");
  const pass = page.getByLabel("Password", { exact: true });
  await pass.fill(password);
  await button(page, "Create account").click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeVisible();
  await button(page, "Back to sign in").click();
  await pass.fill(password);
  await button(page, "Sign in").click();
  await expect(page.locator("p.form-error")).toContainText("confirm");
  expect(
    (await (await page.request.get("/api/account")).json()).authenticated,
  ).toBe(false);
  expect(await (await request.post(fixture + "/test/confirm")).json()).toEqual({
    confirmed: true,
  });
  await pass.fill(password);
  await button(page, "Sign in").click();
  await expect(page).toHaveURL(origin + "/organizations");
  await startApplication(page);
});
test("Google return, new organization, review, access controls, issue and revoke a device API key", async ({
  page,
  request,
}) => {
  const name = "Isolated library " + randomUUID();
  await page.goto("/organizations");
  expect(
    (
      await page.request.post("/api/organizations", {
        headers: { origin },
        data: { name },
      })
    ).status(),
  ).toBe(401);
  await page
    .getByRole("link", { name: "Sign in or create an account" })
    .click();
  await button(page, "Continue with Google").click();
  await page.getByRole("link", { name: "Continue to ICAAN" }).click();
  await expect(page).toHaveURL(origin + "/organizations");
  await startApplication(page);
  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Organization category").selectOption("library");
  await page.getByLabel("Country / Region").fill("Australia");
  await page.getByLabel("Website (optional)").fill("https://example.test");
  const email = page.getByLabel("Contact email (optional)");
  await email.fill("invalid");
  await button(page, "Submit organization application").click();
  expect(
    await email.evaluate((el: HTMLInputElement) => el.validity.typeMismatch),
  ).toBe(true);
  await email.fill("owner@example.test");
  await page
    .getByLabel("Description (optional)")
    .fill("Isolated library sensors");
  await button(page, "Submit organization application").click();
  const card = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name }) })
    .last();
  await expect(card).toContainText("Pending reviewer approval");
  await expect(card.getByText("Generate API key")).toHaveCount(0);
  const org = (
    await (await page.request.get("/api/organizations")).json()
  ).find((o: { name: string }) => o.name === name);
  expect(org).toMatchObject({
    role: "owner",
    category: "library",
    status: "pending",
    region: "Australia",
    contactEmail: "owner@example.test",
    description: "Isolated library sensors",
    website: "https://example.test",
  });
  const deviceURL = api + "/api/v1/organizations/" + org.id + "/devices";
  const issue = (role: string) =>
    request.post(deviceURL, {
      headers: { authorization: "Bearer isolated-" + role },
      data: { label: "Isolated" },
    });
  expect((await issue("participant")).status()).toBe(403);
  expect(
    (
      await page.request.post("/api/review/organizations", {
        headers: { origin },
        data: { orgId: org.id, decision: "approved" },
      })
    ).status(),
  ).toBe(403);
  await login(page, "reviewer");
  expect(await (await page.request.get("/api/organizations")).json()).toEqual(
    [],
  );
  await page.goto("/review");
  await page.getByRole("button", { name: "Applications", exact: true }).click();
  const application = page.locator("article").filter({ hasText: name });
  await application.getByText("Approve organization").click();
  await expect(application).toHaveCount(0);
  expect((await issue("reviewer")).status()).toBe(403);
  await login(page);
  await page.goto("/organizations");
  await expect(card).toContainText("approved");
  await expect(page.getByLabel("Organization name")).toHaveCount(0);
  await startApplication(page);
  await page.getByLabel("Organization name").fill("Second group");
  await button(page, "Close registration").click();
  await startApplication(page);
  await expect(page.getByLabel("Organization name")).toHaveValue(
    "Second group",
  );
  await button(page, "Close registration").click();
  await expect(
    card.getByText(/Mobile app integration|Generate handoff key/),
  ).toHaveCount(0);
  const retired = await request.post(
    api + "/api/v1/organizations/" + org.id + "/handoff-keys",
    {
      headers: { authorization: "Bearer isolated-participant" },
      data: { label: "old client" },
    },
  );
  expect([404, 405]).toContain(retired.status());
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  await card.getByRole("button", { name: "API keys", exact: true }).click();
  await card.getByText("Create API key", { exact: true }).click();
  await card.getByText("Generate API key").click();
  const codes = page.getByRole("status").locator("code");
  const deviceId = await codes.nth(0).innerText();
  const key = await codes.nth(1).innerText();
  await button(page, "I have saved this key").click();

  await expect(card).toContainText("Needs a venue");
  await card.getByText("Assign venue").click();
  await card.getByLabel("Venue name").fill("Isolated public room");
  await card.getByLabel("Latitude").fill("-33.88");
  await card.getByLabel("Longitude").fill("151.2");
  await card.getByText("Save venue").click();
  await expect(card).toContainText("Isolated public room · Owner review");
  const orgs = await (await page.request.get("/api/organizations")).json();
  const venue = orgs.find((item: { id: string }) => item.id === org.id)
    .devices[0].venueId;
  const endpoint = api + "/api/v1/venues/" + venue;
  const event = {
    id: randomUUID(),
    observedAt: new Date().toISOString(),
    co2: 602,
    humidity: 0,
    source: "Isolated sensor",
    schemaVersion: 1,
    qualityFlags: [],
  };
  const send = () =>
    request.post(api + "/api/v1/measurements/batches", {
      headers: { authorization: "Device " + key },
      data: { deviceId, events: [event], backfill: false },
    });
  expect(await (await send()).json()).toMatchObject({ accepted: 1 });
  expect(await (await send()).json()).toMatchObject({ duplicates: 1 });
  expect((await request.get(endpoint)).status()).toBe(404);
  await card.getByText("Manage sensor").click();
  await expect(card).toContainText("602 ppm");
  await card.getByText("Publish reading").click();
  await expect(card).toContainText("Published at Isolated public room.");
  await expect(card.getByText("Publish reading")).toHaveCount(0);
  expect((await request.get(endpoint)).status()).toBe(200);
  await card.getByText("Close setup").click();
  await card.getByRole("button", { name: "API keys", exact: true }).click();
  await card.getByText("Revoke", { exact: true }).click();
  await expect(card.locator("li").filter({ hasText: "Revoked" })).toHaveCount(
    1,
  );
  expect([401, 403]).toContain((await send()).status());
});
test("declined applicant sees the reason and no key controls", async ({
  page,
}) => {
  const name = "Decline fixture " + randomUUID();
  await login(page);
  const res = await page.request.post("/api/organizations", {
    headers: { origin },
    data: { name },
  });
  expect(res.status()).toBe(201);
  await login(page, "reviewer");
  await page.goto("/review");
  await page.getByRole("button", { name: "Applications", exact: true }).click();
  const app = page.locator("article").filter({ hasText: name });
  await app
    .getByPlaceholder("Optional reviewer note")
    .fill("Please supply a venue.");
  await app.getByText("Decline", { exact: true }).click();
  await expect(app).toHaveCount(0);
  await login(page);
  await page.goto("/organizations");
  const card = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name }) })
    .last();
  await expect(card).toContainText(
    "Application declined: Please supply a venue.",
  );
  await expect(card.getByText("Generate API key")).toHaveCount(0);
});
test("guest validation, all metrics, independent review, public detail and follow-up at same venue", async ({
  page,
  request,
}) => {
  const name = "Isolated guest " + randomUUID();
  const d = await enter(page, name);
  await button(page, "Submit reading").click();
  await expect(d).toContainText("Enter at least one measurement");
  await d.getByLabel("CO₂ reading").fill("825");
  await d.getByLabel("Place category").selectOption("library");
  await d.getByLabel("Temperature").fill("-1.5");
  await d.getByLabel("PM₂.₅").fill("0");
  await d.getByLabel("Humidity").fill("0");
  await d.getByText("Add details", { exact: false }).first().click();
  await button(page, "Aranet4").click();
  await d.getByLabel("Notes").fill("Private test note");
  await button(page, "Submit reading").click();
  await button(page, "Submit as guest").click();
  await expect(d).toContainText("guest reading is pending review");
  const snap = async () =>
    await (
      await request.get(
        api +
          "/api/v1/map/snapshot?west=151.19&south=-33.89&east=151.23&north=-33.85",
      )
    ).json();
  expect(JSON.stringify(await snap())).not.toContain(name);
  await login(page, "reviewer");
  await page.goto("/review");
  const row = (await (await page.request.get("/api/review")).json()).find(
    (r: { name: string }) => r.name === name,
  );
  expect(row).toMatchObject({
    co2: 825,
    temperature: -1.5,
    humidity: 0,
    pm25: 0,
    placeType: "library",
    instrument: "Aranet4",
    notes: "Private test note",
  });
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(button(page, "Publish reading")).toBeDisabled();
  await page.getByLabel("I checked").check();
  const published = page.waitForResponse(
    (r) => r.url().endsWith("/api/review") && r.request().method() === "POST",
  );
  await button(page, "Publish reading").click();
  const result = await (await published).json();
  expect(result.status).toBe("published");
  const venue = await (
    await request.get(api + "/api/v1/venues/" + result.venueId)
  ).json();
  expect(venue).toMatchObject({
    name,
    co2: 825,
    temperature: -1.5,
    humidity: 0,
    pm25: 0,
    placeType: "library",
  });
  expect(JSON.stringify(venue)).not.toContain("Private test note");
  expect(JSON.stringify(await snap())).toContain(name);
  const repeat = await request.post(api + "/api/v1/submissions/guest", {
    data: {
      name,
      id: randomUUID(),
      venueId: venue.id,
      latitude: -33.88,
      longitude: 151.2,
      co2: 750,
      observedAt: new Date().toISOString(),
    },
  });
  expect(repeat.status()).toBe(200);
});
test("signed-in non-CO2 observation, photo failure warning, retained history", async ({
  page,
}) => {
  const name = "Isolated photo " + randomUUID();
  await login(page);
  const d = await enter(page, name);
  await d.getByLabel("Humidity").fill("0");
  await d.getByText("Add details", { exact: false }).first().click();
  await d.locator("input[type=file]").setInputFiles({
    name: "monitor.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(d.getByAltText("Monitor photo preview")).toBeVisible();
  await page.route(
    "**/api/submissions/*/photo",
    (r) => r.fulfill({ status: 503, json: { error: "Test outage" } }),
    { times: 1 },
  );
  await button(page, "Submit reading").click();
  await expect(d.getByRole("alert")).toContainText("photo upload");
  await button(page, "Retry photo").click();
  await expect(d.getByRole("status")).toHaveText("Photo attached.");
  await d.getByText("View my readings").click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  const rows = await (await page.request.get("/api/submissions")).json();
  expect(rows.filter((r: { name: string }) => r.name === name)).toHaveLength(1);
  expect(rows.find((r: { name: string }) => r.name === name)).toMatchObject({
    humidity: 0,
    status: "pending",
  });
});

test("guest retry, rejected input, private photo, humidity-only publication and chart", async ({
  page,
  request,
}) => {
  const name = "Humidity only " + randomUUID();
  const body = {
    id: randomUUID(),
    name,
    latitude: -33.88,
    longitude: 151.2,
    humidity: 0,
    observedAt: new Date().toISOString(),
    placeType: "library",
  };
  const photoKey = randomUUID();
  const send = (data: object) =>
    request.post(api + "/api/v1/submissions/guest", {
      data,
      headers: { "X-Photo-Key": photoKey },
    });
  for (const invalid of [
    { humidity: undefined },
    { humidity: 101 },
    { latitude: undefined },
    { longitude: null },
    { observedAt: "2000-01-01T00:00:00Z" },
    { observedAt: new Date(Date.now() + 3600000).toISOString() },
    { extra: "invalid" },
    { venueId: randomUUID() },
  ]) {
    expect((await send({ ...body, ...invalid })).status()).toBe(400);
  }
  for (const res of await Promise.all([send(body), send(body)])) {
    expect(await res.json()).toMatchObject({
      status: "pending",
      deviceVerified: false,
      id: body.id,
    });
  }
  expect((await send({ ...body, humidity: 1 })).status()).toBe(409);
  const photo = await request.post(
    api + "/api/v1/submissions/" + body.id + "/photo",
    {
      headers: { "Content-Type": "image/png", "X-Photo-Key": photoKey },
      data: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    },
  );
  expect(photo.status()).toBe(201);
  const { photoId } = await photo.json();
  const photoPath = api + "/api/v1/photos/" + photoId;
  expect((await request.get(photoPath)).status()).toBe(401);
  expect(
    (
      await request.get(photoPath, {
        headers: { Authorization: "Bearer isolated-participant" },
      })
    ).ok(),
  ).toBe(false);
  await login(page, "reviewer");
  await page.goto("/review");
  const rows = (await (await page.request.get("/api/review")).json()).filter(
    (r: { id: string }) => r.id === body.id,
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ photoId, isAnonymous: true, humidity: 0 });
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByAltText("Submitted monitor photo")).toBeVisible();
  const decision = await page.request.post("/api/review", {
    headers: { origin },
    data: {
      decision: "published",
      id: body.id,
      subject: rows[0].subject,
      note: "Checked",
    },
  });
  const { venueId } = await decision.json();
  expect(venueId).toBeTruthy();
  expect(await (await send(body)).json()).toMatchObject({
    status: "published",
    publishedVenueId: venueId,
  });
  const url = api + "/api/v1/venues/" + venueId;
  const detail = await (await request.get(url)).json();
  expect(detail).toMatchObject({ name, humidity: 0 });
  expect(detail).not.toHaveProperty("co2");
  expect(detail).not.toHaveProperty("photoId");
  const from = new Date(Date.now() - 3600000).toISOString(),
    to = new Date(Date.now() + 60000).toISOString();
  const history = await (
    await request.get(url + "/history", { params: { from, to } })
  ).json();
  expect(history[0]).toMatchObject({ humidity: 0, humidityCount: 1, count: 0 });
  expect(history[0]).not.toHaveProperty("co2");
  const snapshot = async (metric: string) =>
    (
      await (
        await request.get(
          api +
            "/api/v1/map/snapshot?west=151.19&south=-33.89&east=151.23&north=-33.85&placeType=library&metric=" +
            metric,
        )
      ).json()
    ).points.find((r: { id: string }) => r.id === venueId);
  expect(await snapshot("humidity")).toMatchObject({ name, value: 0 });
  expect(await snapshot("co2")).toBeUndefined();
  await page.goto("/venues/" + venueId);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(
    page.getByText("Latest measurements", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("main")).not.toContainText("NaN");
});
