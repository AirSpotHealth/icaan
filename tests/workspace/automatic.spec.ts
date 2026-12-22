import { airspotChecks } from "./airspot";
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
const api = process.env.ICAAN_BROWSER_API;
const fixture = "http://127.0.0.1:3301";
const origin = "http://127.0.0.1:3300";
test.skip(!api, "Run via python3 scripts/participation.py");
test.use({ ignoreHTTPSErrors: true });
test.beforeEach(async ({ context, request }, info) => {
  await request.post(fixture + "/test/reset", { data: {} });
  await context.route("**/*", (r) =>
    ["127.0.0.1", "localhost"].includes(new URL(r.request().url()).hostname)
      ? r.continue()
      : r.abort(),
  );
  await context.route("https://api.mapbox.com/styles/v1/**", (r) =>
    r.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  if (info.title === sensorTest) return;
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
// Chromium normalises datetime-local values by omitting zero seconds.
// Playwright requires the supplied string to match that normalised value.
function observationTime(time: Date) {
  return new Date(+time - time.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, time.getSeconds() === 0 ? 16 : 19);
}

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

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const photo = { name: "monitor.png", mimeType: "image/png", buffer: png };
const reviewer = { Authorization: "Bearer isolated-reviewer" };
const contributor = { Authorization: "Bearer isolated-participant" };
test("guest auto-publication, private monitor photo, repeated place, stale report and reviewer resolution", async ({
  page,
  request,
}) => {
  const name = "Isolated auto " + randomUUID();
  const dialog = await enter(page, name);
  await expect(dialog).toContainText("Photos and notes stay private");
  await dialog.getByLabel("CO₂ reading").fill("827");
  await dialog.getByLabel("PM₂.₅").fill("0");
  await dialog.getByLabel("Temperature").fill("-3.75");
  await dialog.getByLabel("Humidity").fill("41");
  await dialog.locator(".reading-extras summary").click();
  const file = dialog.locator("input[type=file]");
  await file.setInputFiles({
    ...photo,
    buffer: Buffer.from("invalid-test-only"),
  });
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t read");
  await file.setInputFiles(photo);
  await expect(dialog.getByAltText("Monitor photo preview")).toBeVisible();
  await button(page, "Remove photo").click();
  await expect(dialog.getByAltText("Monitor photo preview")).toHaveCount(0);
  await file.setInputFiles(photo);
  await expect(dialog.getByAltText("Monitor photo preview")).toBeVisible();
  await button(page, "Submit reading").click();
  let photoId = "";
  let attempts = 0;
  await page.route("**/api/submissions/*/photo", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    const id = (await response.json()).photoId;
    if (++attempts === 1) {
      photoId = id;
      // The server committed the photo but its acknowledgement was lost.
      return route.abort();
    }
    expect(id).toBe(photoId);
    await route.fulfill({ response });
  });
  await button(page, "Submit as guest").click();
  await expect(dialog).toContainText("published to the map");
  await expect(dialog.getByRole("alert")).toContainText("photo upload");
  await button(page, "Retry photo").click();
  await expect(dialog.getByRole("status")).toHaveText("Photo attached.");
  expect(attempts).toBe(2);
  expect(photoId).toBeTruthy();
  const fileUrl = api + "/api/v1/photos/" + photoId;
  expect((await request.get(fileUrl)).status()).toBe(401);
  const checked = await request.get(fileUrl, { headers: reviewer });
  expect(checked.status()).toBe(200);
  expect(checked.headers()["content-type"]).toBe("image/jpeg");
  await expect(dialog).toContainText("published to the map");
  await dialog.getByRole("link", { name: "View location" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  const venueId = new URL(page.url()).pathname.split("/").at(-1);
  const url = api + "/api/v1/venues/" + venueId;
  const first = await (await request.get(url)).json();
  expect(first).toMatchObject({
    name,
    co2: 827,
    pm25: 0,
    temperature: -3.75,
    humidity: 41,
  });
  expect(first).not.toHaveProperty("photoId");
  await button(page, "Report this reading").click();
  await page.getByLabel("What’s wrong").selectOption("time");
  await button(page, "Send report").click();
  await expect(page.getByText(/Report sent/)).toBeVisible();
  const report = { venueId, revision: first.revision, reason: "time" };
  expect(
    (await request.post(api + "/api/v1/reports", { data: report })).status(),
  ).toBe(200);
  expect(
    (
      await request.post(api + "/api/v1/reports", {
        data: { ...report, reason: "invalid" },
      })
    ).status(),
  ).toBe(400);
  const inbox = api + "/api/v1/review/reports";
  expect((await request.get(inbox)).status()).toBe(401);
  expect((await request.get(inbox, { headers: contributor })).status()).toBe(
    403,
  );
  const reports = async () =>
    (await (await request.get(inbox, { headers: reviewer })).json()).filter(
      (r: { venueId: string }) => r.venueId === venueId,
    );
  const rows = await reports();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ current: true, reason: "time", co2: 827 });
  expect(
    (
      await request.post(inbox, {
        headers: contributor,
        data: { id: rows[0].id },
      })
    ).status(),
  ).toBe(403);
  await login(page);
  await page.reload();
  await page.getByRole("link", { name: "Add a reading here" }).click();
  await dialog.getByLabel("Humidity").fill("0");
  await dialog.locator(".reading-time summary").click();
  const later = new Date(Date.now() + 60000);
  await dialog
    .getByLabel("Observation time", { exact: true })
    .fill(observationTime(later));
  await button(page, "Submit reading").click();
  await expect(dialog).toContainText("published to the map");
  await expect(
    dialog.getByRole("link", { name: "View location" }),
  ).toHaveAttribute("href", "/venues/" + venueId);
  const last = await (await request.get(url)).json();
  expect(last).toMatchObject({ name, humidity: 0 });
  expect(last).not.toHaveProperty("co2");
  expect(last.revision).toBeGreaterThan(first.revision);
  expect(
    (await request.post(api + "/api/v1/reports", { data: report })).status(),
  ).toBe(409);
  const late = {
    id: randomUUID(),
    name,
    venueId,
    latitude: -33.88,
    longitude: 151.2,
    pm25: 6,
    observedAt: new Date(Date.now() - 60000).toISOString(),
  };
  for (const result of await Promise.all(
    [1, 2].map(() =>
      request.post(api + "/api/v1/submissions/guest", { data: late }),
    ),
  )) {
    expect(await result.json()).toMatchObject({
      publishedVenueId: venueId,
      status: "published",
    });
  }
  expect(await (await request.get(url)).json()).toEqual(last);
  const history = await (
    await request.get(url + "/history", {
      params: {
        from: new Date(Date.now() - 3600000).toISOString(),
        to: new Date(Date.now() + 120000).toISOString(),
      },
    })
  ).json();
  for (const [field, count] of Object.entries({
    count: 1,
    pm25Count: 2,
    humidityCount: 2,
    temperatureCount: 1,
  })) {
    expect(
      history.reduce(
        (sum: number, h: Record<string, number>) => sum + (h[field] ?? 0),
        0,
      ),
    ).toBe(count);
  }
  await login(page, "reviewer");
  await page.goto("/review");
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByText(/Reported readings/).click();
  const item = page.locator("article").filter({ hasText: name });
  await expect(item).toContainText("Superseded");
  await item.getByRole("button", { name: "Mark checked" }).click();
  await expect(item).toHaveCount(0);
  expect(await reports()).toEqual([]);
  expect(await (await request.get(url)).json()).toEqual(last);
});
test("private photo key, malformed input, duplicate attachment, account ownership", async ({
  request,
}, info) => {
  const key = randomUUID();
  for (const guest of [true, false]) {
    const data = {
      id: randomUUID(),
      name: "Isolated monitor " + randomUUID(),
      latitude: -33.88,
      longitude: 151.2,
      temperature: 0,
      observedAt: new Date().toISOString(),
      address: "",
      instrument: "",
      notes: "",
    };
    const path = api + "/api/v1/submissions";
    const headers = guest ? { "X-Photo-Key": key } : contributor;
    const submitted = await request.post(path + (guest ? "/guest" : ""), {
      data,
      headers,
    });
    expect(await submitted.json()).toMatchObject({ status: "published" });
    const upload = (body: Buffer, auth: Record<string, string>) =>
      request.post(path + "/" + data.id + "/photo", {
        data: body,
        headers: {
          ...auth,
          "Content-Type": "image/png",
          "X-Forwarded-For":
            info.project.name === "mobile" ? "192.0.2.81" : "192.0.2.82",
        },
      });
    expect((await upload(png, {})).status()).toBe(401);
    expect((await upload(png, { "X-Photo-Key": randomUUID() })).status()).toBe(
      404,
    );
    expect((await upload(Buffer.from("not-a-photo"), headers)).status()).toBe(
      400,
    );
    expect((await upload(Buffer.alloc(524289), headers)).status()).toBe(400);
    const saved = await upload(png, headers);
    expect(saved.status()).toBe(201);
    const receipt = await saved.json();
    expect(await (await upload(png, headers)).json()).toEqual(receipt);
    const different = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
      "base64",
    );
    expect((await upload(different, headers)).status()).toBe(409);
    const owner = await request.get(api + "/api/v1/photos/" + receipt.photoId, {
      headers: contributor,
    });
    expect(owner.status()).toBe(guest ? 404 : 200);
  }
});
test("profile edits wait for the saved values, including after a retry", async ({
  page,
}) => {
  await login(page);
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(
    "**/api/profile",
    async (route) => {
      await pending;
      await route.fulfill({ status: 503, json: { error: "Unavailable" } });
    },
    { times: 1 },
  );
  await page.goto("/account");
  const username = page.getByLabel("Username");
  await expect(username).toBeDisabled();
  await expect(page.getByLabel("Display name")).toBeDisabled();
  await expect(button(page, "Save profile")).toBeDisabled();
  resume();
  await expect(button(page, "Try again")).toBeVisible();
  await expect(username).toBeDisabled();
  await expect(button(page, "Sign out")).toBeEnabled();
  await button(page, "Try again").click();
  await expect(username).toBeEditable();
});

test("profile save, reload, sign out and private route protection", async ({
  page,
}) => {
  await login(page);
  await page.goto("/account");
  const username = "user-" + randomUUID().slice(0, 8);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Display name").fill("Isolated tester");
  await button(page, "Save profile").click();
  await expect(page.getByRole("status")).toContainText("Profile saved");
  await page.reload();
  await expect(page.getByLabel("Username")).toHaveValue(username);
  await button(page, "Sign out").click();
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toBeVisible();
  expect((await page.request.get("/api/submissions")).status()).toBe(401);
});

test("First Google sign-in starts empty and returns to the same private profile and application", async ({
  page,
  request,
}, info) => {
  await request.post(fixture + "/test/reset", {
    data: { newGoogle: info.project.name },
  });
  const get = async (path: string) => {
    const response = await page.request.get("/api/" + path);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const connect = async () => {
    await page.goto("/organizations");
    await page
      .getByRole("link", { name: "Sign in or create an account" })
      .click();
    await button(page, "Continue with Google").click();
    await page.getByRole("link", { name: "Continue to ICAAN" }).click();
    await expect(page).toHaveURL(origin + "/organizations");
    expect(await get("account")).toMatchObject({
      authenticated: true,
      canReview: false,
    });
  };
  await connect();
  expect(await get("profile")).toEqual({ profile: null });
  expect(await get("submissions")).toEqual([]);
  expect(await get("organizations")).toEqual([]);
  expect((await page.request.get("/api/review")).status()).toBe(403);

  const name = "Isolated new library " + randomUUID();
  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Organization category").selectOption("library");
  await page.getByLabel("Country / Region").fill("Australia");
  await button(page, "Submit organization application").click();
  await expect(page.getByText("Pending reviewer approval")).toBeVisible();
  const organizations = await get("organizations");
  expect(organizations).toMatchObject([
    { id: expect.any(String), name, role: "owner", status: "pending" },
  ]);

  const username = "google-" + randomUUID().slice(0, 8);
  await page.goto("/account");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Display name").fill("Isolated Google tester");
  await button(page, "Save profile").click();
  await expect(page.getByRole("status")).toContainText("Profile saved");
  await button(page, "Sign out").click();
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toBeVisible();
  expect((await page.request.get("/api/organizations")).status()).toBe(401);
  await connect();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  expect(await get("organizations")).toEqual(organizations);
  expect(await get("profile")).toMatchObject({ profile: { username } });
  expect(
    await (await request.get(fixture + "/test/oauth")).json(),
  ).toMatchObject({ exchanges: 2 });

  // Switch accounts through the UI. Injecting cookies into a live page can
  // race with an in-flight session renewal from the previous identity.
  await page.goto("/account");
  await expect(page.getByLabel("Username")).toHaveValue(username);
  await button(page, "Sign out").click();
  await expect(
    page.getByRole("heading", { name: "Sign in to ICAAN" }),
  ).toBeVisible();
  expect((await page.request.get("/api/profile")).status()).toBe(401);
  await button(page, "Create account").click();
  await page.getByLabel("Email address").fill("participant@example.test");
  const pass = page.getByLabel("Password", { exact: true });
  await pass.fill("isolated-passphrase");
  await button(page, "Create account").click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeVisible();
  await request.post(fixture + "/test/confirm");
  await button(page, "Back to sign in").click();
  await pass.fill("isolated-passphrase");
  await button(page, "Sign in").click();
  await expect(page).toHaveURL(origin + "/dashboard");
  await expect(page.getByText(name)).toHaveCount(0);
  if (info.project.name === "mobile") await button(page, "Menu").click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  const emailProfile = await request.get(api + "/api/v1/profile", {
    headers: contributor,
  });
  expect(emailProfile.status()).toBe(200);
  expect(await get("profile")).toEqual(await emailProfile.json());
  expect(await get("organizations")).not.toContainEqual(
    expect.objectContaining({ name }),
  );
  expect((await get("profile")).profile?.username).not.toBe(username);
});

test("account requests are bounded and sign-out stays available", async ({
  request,
}, info) => {
  const client = info.project.name === "desktop" ? "192.0.2.10" : "192.0.2.20";
  const post = (action: string) =>
    request.post(origin + "/api/account", {
      headers: { Origin: origin, "X-Forwarded-For": client },
      data: { action, email: "invalid" },
    });
  for (let i = 0; i < 20; i++) {
    expect((await post("signin")).status()).toBe(400);
  }
  const limited = await post("signup");
  expect(limited.status()).toBe(429);
  const seconds = Number(limited.headers()["retry-after"]);
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThanOrEqual(60);
  expect((await post("signout")).ok()).toBeTruthy();
});

const fields = [
  ["co2", "CO₂ reading", "821", "ppm"],
  ["temperature", "Temperature", "-2.5", "°C"],
  ["humidity", "Humidity", "0", "%"],
  ["pm25", "PM₂.₅", "7.5", "µg/m³"],
] as const;

for (const guest of [true, false]) {
  test(`${guest ? "Guest" : "Account"} enters all 15 metric combinations at one venue and sees updated history`, async ({
    page,
    request,
  }, info) => {
    test.setTimeout(90000);
    // Use separate test clients so desktop and mobile can each exercise the
    // complete form without consuming each other's daily guest allowance.
    await page.route("**/api/submissions/guest", (route) =>
      route.continue({
        headers: {
          ...route.request().headers(),
          "x-forwarded-for":
            info.project.name === "mobile" ? "192.0.2.71" : "192.0.2.72",
        },
      }),
    );
    // The compiled public URL is fixed. Send chart GETs to the ephemeral Go
    // server instead of the account fixture server. Preserve its real body.
    await page.route("**/api/v1/venues/*/history?*", async (route) => {
      const u = new URL(route.request().url());
      const response = await request.get(api + u.pathname + u.search);
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "access-control-allow-origin": origin,
        },
      });
    });
    if (!guest) await login(page);
    const name = "Isolated combinations " + randomUUID();
    const seed = await request.post(api + "/api/v1/submissions", {
      headers: contributor,
      data: {
        id: randomUUID(),
        name,
        latitude: -33.88,
        longitude: 151.2,
        temperature: 12,
        address: "",
        instrument: "",
        notes: "",
        observedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
    });
    expect(seed.ok()).toBeTruthy();
    const venueId = (await seed.json()).publishedVenueId;
    expect(venueId).toBeTruthy();
    await page.goto("/venues/" + venueId);
    const latest = page.getByRole("region", { name: "Latest reading" });
    const history = page.getByRole("region", { name: "Reading history" });
    const select = history.getByRole("combobox");
    const counts = [0, 1, 0, 0];
    await expect(history.locator(".history-summary")).toContainText(
      "1 sample across",
    );
    for (let mask = 1; mask <= 15; mask++) {
      await test.step("Submit combination " + mask, async () => {
        await page.getByRole("link", { name: "Add a reading here" }).click();
        const dialog = page.getByRole("dialog");
        for (const [i, [, label, value]] of fields.entries()) {
          if (!(mask & (1 << i))) continue;
          await dialog.getByLabel(label, { exact: true }).fill(value);
          counts[i]++;
        }
        await button(page, "Submit reading").click();
        if (guest) await button(page, "Submit as guest").click();
        await expect(dialog).toContainText("published to the map");
        await expect(
          dialog.getByRole("link", { name: "View location" }),
        ).toHaveAttribute("href", "/venues/" + venueId);
        await button(page, "Done").click();
        await expect(latest).toContainText(
          fields[fields.findIndex((_, i) => !!(mask & (1 << i)))][2],
        );
        const actual = await (
          await request.get(api + "/api/v1/venues/" + venueId)
        ).json();
        for (const [i, [key, , value, unit]] of fields.entries()) {
          if (mask & (1 << i)) {
            expect(actual[key]).toBe(Number(value));
            await expect(latest).toContainText(value + " " + unit);
            await select.selectOption(key);
            await expect(history.locator(".history-summary")).toContainText(
              counts[i] +
                (counts[i] === 1 ? " sample across" : " samples across"),
            );
          } else {
            expect(actual).not.toHaveProperty(key);
            await expect(latest).not.toContainText(value + " " + unit);
          }
        }
      });
    }
    // An older measurement updates history without changing the latest revision.
    await select.selectOption("co2");
    const before = await (
      await request.get(api + "/api/v1/venues/" + venueId)
    ).json();
    await page.getByRole("link", { name: "Add a reading here" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("CO₂ reading").fill("600");
    await dialog.locator(".reading-time summary").click();
    const late = new Date(Date.now() - 3600000);
    late.setSeconds(0, 0); // Exercise the whole-minute input format on every run.
    await dialog
      .getByLabel("Observation time", { exact: true })
      .fill(observationTime(late));
    await button(page, "Submit reading").click();
    if (guest) await button(page, "Submit as guest").click();
    await expect(dialog).toContainText("published to the map");
    await button(page, "Done").click();
    await expect(history.locator(".history-summary")).toContainText(
      "9 samples across",
    );
    expect(
      await (await request.get(api + "/api/v1/venues/" + venueId)).json(),
    ).toEqual(before);
    await expect(latest).toContainText("821 ppm");
  });
}

for (const provider of ["email", "Google"]) {
  test(`A new ${provider} session publishes the original draft with a private photo exactly once`, async ({
    page,
    context,
    request,
  }) => {
    const name = "Isolated inline " + provider + " " + randomUUID();
    const dialog = await enter(page, name);
    await dialog.getByLabel("PM₂.₅").fill("12.25");
    await dialog.getByLabel("Humidity").fill("0");
    await dialog.locator(".reading-extras summary").click();
    await dialog.getByLabel("Notes").fill("Isolated private note");
    await dialog.locator("input[type=file]").setInputFiles(photo);
    await expect(dialog.getByAltText("Monitor photo preview")).toBeVisible();
    const posts: string[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/submissions"
      )
        posts.push(r.postDataJSON().id);
    });
    await button(page, "Submit reading").click();
    await expect(button(page, "Submit as guest")).toBeVisible();
    const uploaded = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith("/photo"),
    );
    if (provider === "email") {
      await button(page, "Create an account").click();
      await dialog.getByLabel("Email address").fill("participant@example.test");
      const password = dialog.getByLabel("Password", { exact: true });
      await password.fill("isolated-passphrase");
      await button(page, "Create account").click();
      await expect(dialog.getByRole("status")).toContainText(
        "Check your email",
      );
      await expect(password).toHaveValue("");
      await password.fill("isolated-passphrase");
      await button(page, "Sign in and submit").click();
      await expect(dialog.getByRole("alert")).toContainText("confirm");
      expect(posts).toHaveLength(1);
      expect(
        (await (await request.post(fixture + "/test/confirm")).json())
          .confirmed,
      ).toBe(true);
      await password.fill("isolated-passphrase");
      await button(page, "Sign in and submit").click();
    } else {
      const next = context.waitForEvent("page");
      await button(page, "Continue with Google").click();
      const popup = await next;
      await popup.getByRole("link", { name: "Continue to ICAAN" }).click();
      await expect(
        popup.getByRole("heading", { name: "Dashboard", exact: true }),
      ).toBeVisible();
      await page.bringToFront();
      const returned = button(page, "I’ve signed in");
      if (await returned.isVisible()) await returned.click();
    }
    await expect(dialog).toContainText("published to the map");
    expect((await uploaded).status()).toBe(201);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toBe(posts[1]);
    const rows = await (
      await page.request.get("/api/submissions?limit=100")
    ).json();
    const matching = rows.filter((row: { name: string }) => row.name === name);
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({
      id: posts[0],
      pm25: 12.25,
      humidity: 0,
      status: "published",
      notes: "Isolated private note",
    });
    const published = await (
      await request.get(api + "/api/v1/venues/" + matching[0].publishedVenueId)
    ).json();
    expect(published).toMatchObject({ name, pm25: 12.25, humidity: 0 });
    for (const key of ["co2", "photoId", "notes", "subject"])
      expect(published).not.toHaveProperty(key);
  });
}

const sensorTest =
  "A live device updates the selected map location and its open chart";
test(sensorTest, async ({ page, request }, info) => {
  const [deviceId, key, venueId] =
    process.env["ICAAN_SENSOR_" + info.project.name]!.split(",");
  const at = Date.now() - 240000;
  const reading = (index: number, co2: number) => ({
    id: randomUUID(),
    observedAt: new Date(at + index * 60000).toISOString(),
    co2,
    humidity: 0,
    temperature: 21.5,
    pm25: 2.5,
    source: "isolated",
    qualityFlags: ["SYNTHETIC"],
    schemaVersion: 1,
  });
  async function upload(
    event: ReturnType<typeof reading>,
    duplicate = false,
    skipped = false,
  ) {
    const response = await request.post(api + "/api/v1/measurements/batches", {
      headers: { Authorization: "Device " + key },
      data: { deviceId, events: [event], backfill: false },
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      accepted: duplicate || skipped ? 0 : 1,
      duplicates: Number(duplicate),
      skipped: Number(skipped),
    });
  }
  await upload(reading(0, 700));
  await upload(reading(0.25, 999), false, true);
  // Route the fixed build-time public origin to the disposable service. Use
  // its actual tiles, JSON, native WebSocket handshake and live revisions.
  await page.route("**/api/v1/**", (route) => {
    const u = new URL(route.request().url());
    return route.continue({ url: api + u.pathname + u.search });
  });
  await page.addInitScript((base) => {
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        const u = new URL(String(url));
        super(
          u.pathname === "/api/v1/live"
            ? base.replace("http:", "ws:") + u.pathname + u.search
            : url,
          protocols,
        );
      }
    };
  }, api!);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/map/" + venueId);
  const detail = page.getByRole("complementary", { name: "Location details" });
  await expect(detail.locator(".detail-value strong")).toHaveText("700");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
    { timeout: 10000 },
  );
  await detail.locator(".detail-history summary").click();
  const chart = detail.locator(".history-summary");
  await expect(chart).toContainText("1 sample across");
  for (const i of [1, 2, 3]) {
    const event = reading(i, 700 + i);
    await upload(event);
    const start = performance.now();
    await expect(detail.locator(".detail-value strong")).toHaveText(
      String(event.co2),
      { timeout: 5000 },
    );
    await expect(chart).toContainText(i + 1 + " samples across", {
      timeout: 5000,
    });
    console.log(
      "Device acknowledgement to visible detail and chart",
      info.project.name,
      i,
      Math.round(performance.now() - start),
      "ms",
    );
    if (i === 2) await upload(event, true);
  }
  await upload(reading(-1, 500));
  await expect(chart).toContainText("5 samples across", { timeout: 6500 });
  await expect(detail.locator(".detail-value strong")).toHaveText("703");
  await expect(detail).toContainText("0 %");
});

airspotChecks(api, login);
