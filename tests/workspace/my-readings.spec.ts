import { test, expect } from "@playwright/test";
test.use({ timezoneId: "Australia/Sydney" });
test.beforeEach(async ({ context, request }) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 27, failPage: true },
  });
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      url: "http://127.0.0.1:3300",
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
});
test("published links, feedback and older pages keep a bounded list and retry errors", async ({
  page,
  request,
}) => {
  const external: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).hostname !== "127.0.0.1") external.push(r.url());
  });
  await page.goto("/my-readings");
  const rows = page.locator(".submission-list article");
  await expect(rows).toHaveCount(25);
  await expect(rows.first().locator(":scope > time")).toHaveAttribute(
    "datetime",
    "2026-11-04T02:00:00Z",
  );
  await expect(rows.first().locator(":scope > time")).toContainText(
    "4 Nov 2026",
  );
  await expect(rows.first().locator(":scope > time")).toContainText(
    "02:00 UTC",
  );
  await rows
    .first()
    .getByRole("button", { name: /Measurement details for/ })
    .click();
  await expect(
    rows
      .nth(0)
      .getByRole("dialog")
      .getByRole("link", { name: "View published location" }),
  ).toHaveAttribute("href", "/venues/33333333-3333-4333-8333-333333333333");
  await expect(rows.nth(1)).toContainText("Reviewer feedback");
  await expect(rows.nth(1)).toContainText("Please check the observation time.");
  await expect(rows.nth(2)).toContainText("Awaiting review");
  await expect(rows.nth(2).getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(rows.nth(0)).toContainText("0%");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Older readings" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Temporary reading-page outage",
  );
  await expect(rows).toHaveCount(25);
  await expect(page.getByRole("status")).toHaveText("Page 1");
  await page.getByRole("button", { name: "Older readings" }).click();
  await expect(page.getByRole("status")).toHaveText("Page 2");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("fixture 26");
  await expect(
    page.getByRole("button", { name: "Older readings" }),
  ).toBeDisabled();
  await expect(page.locator(".submission-list")).toBeFocused();
  await page.getByRole("button", { name: "Newer readings" }).click();
  await expect(page.getByRole("status")).toHaveText("Page 1");
  await expect(rows).toHaveCount(25);
  await expect(
    page.getByRole("button", { name: "Newer readings" }),
  ).toBeDisabled();
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 3 },
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await page.screenshot({
    path: `artifacts/my-readings-${test.info().project.name}.png`,
    fullPage: true,
  });
  expect(external).toEqual([]);
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("expired sessions cannot fetch further reading pages", async ({
  page,
  context,
}) => {
  await page.goto("/my-readings");
  await context.clearCookies();
  await page.getByRole("button", { name: "Older readings" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "session has expired",
  );
  await expect(page.getByRole("status")).toHaveText("Page 1");
  const result = await page.request.get("/api/submissions?limit=25");
  expect(result.status()).toBe(401);
  expect(result.headers()["cache-control"]).toBe("no-store");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Sign in to see your readings." }),
  ).toBeVisible();
  await expect(page.locator(".submission-list")).toHaveCount(0);
});

test("a correction preserves the reading and feedback through a lost acknowledgement and independent review", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 3, count: 0, correction: true },
  });
  const external: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).hostname !== "127.0.0.1") external.push(r.url());
  });
  await page.goto("/my-readings");
  const original = page.locator(".reading-row").filter({
    has: page.getByRole("heading", {
      name: "Isolated review fixture 2",
      exact: true,
    }),
  });
  await original.getByRole("button", { name: "Revise reading" }).click();
  const dialog = page.getByRole("dialog", { name: "Revise reading" });
  await expect(dialog.getByLabel("CO₂", { exact: false })).toBeFocused();
  await expect(dialog).toContainText("Please check the observation time.");
  await expect(dialog.getByLabel("CO₂", { exact: false })).toHaveValue("822");
  await dialog.getByText("Add details", { exact: false }).click();
  for (const name of ["Temperature", "Humidity", "PM₂.₅"])
    await expect(dialog.getByLabel(name, { exact: false })).toHaveValue("0");
  await expect(dialog.getByLabel("Sensor used")).toHaveValue("Test sensor");
  await expect(dialog.getByLabel("Notes")).toHaveValue(
    "Synthetic data for interface verification only.",
  );
  await dialog.getByLabel("CO₂", { exact: false }).fill("810");
  let requests = 0;
  let releaseFailure!: () => void;
  const holdFailure = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });
  await page.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    if (requests++ === 0) {
      await holdFailure;
      return route.fulfill({
        status: 503,
        json: { error: "Isolated lost acknowledgement. Please retry." },
      });
    }
    return route.fulfill({ response });
  });
  await dialog.getByRole("button", { name: "Resubmit for review" }).click();
  await expect(dialog.getByLabel("CO₂", { exact: false })).toBeDisabled();
  releaseFailure();
  await expect(dialog.getByRole("alert")).toContainText("lost acknowledgement");
  await expect(dialog.getByLabel("CO₂", { exact: false })).toHaveValue("810");
  const header = (await dialog.locator("header").boundingBox())!;
  const modal = (await dialog.boundingBox())!;
  expect(header.y).toBeGreaterThanOrEqual(modal.y);
  expect(header.y + header.height).toBeLessThanOrEqual(modal.y + modal.height);
  await page.screenshot({
    path: `artifacts/revise-reading-${test.info().project.name}.png`,
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Resubmit for review" }).click();
  await expect(
    page.getByRole("heading", { name: "Revision submitted" }),
  ).toBeVisible();
  const { submittedReadings } = await (
    await request.get("http://127.0.0.1:3301/test/oauth")
  ).json();
  expect(submittedReadings).toHaveLength(2);
  expect(submittedReadings[0]).toEqual(submittedReadings[1]);
  expect(submittedReadings[0]).toMatchObject({
    revisesId: "00000000-0000-4000-8000-000000000002",
    co2: 810,
    latitude: -33.88,
    longitude: 151.2,
    venueId: "22222222-2222-4222-8222-222222222222",
    observedAt: "2026-11-04T02:00:37.123456Z",
    temperature: 0,
    humidity: 0,
    pm25: 0,
  });
  expect(submittedReadings[0].id).not.toBe(submittedReadings[0].revisesId);
  for (const field of [
    "status",
    "reviewNote",
    "createdAt",
    "revisedById",
    "subject",
    "publishedVenueId",
  ])
    expect(submittedReadings[0]).not.toHaveProperty(field);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".reading-row")).toHaveCount(4);
  await expect(page.locator(".reading-row").first()).toContainText(
    "Awaiting review",
  );
  const declined = page
    .locator(".reading-row")
    .filter({ hasText: "Reviewer feedback" });
  await expect(declined).toContainText("Revision submitted");
  await expect(
    declined.getByRole("button", { name: "Revise reading" }),
  ).toHaveCount(0);
  await expect(declined.locator(".reading-number")).toContainText("822");
  await expect(page.locator(".submission-list")).toBeFocused();
  await page.goto("/review");
  await expect(
    page.getByRole("heading", { name: "Resubmitted after feedback" }),
  ).toBeVisible();
  await expect(page.locator(".review-reading")).toContainText(
    "Please check the observation time.",
  );
  await expect(page.locator(".review-measurement strong")).toHaveText("810");
  await page.getByLabel("I checked").check();
  await page.getByRole("button", { name: "Publish reading" }).click();
  await expect(page.getByRole("status")).toContainText("published");
  const decisions = await (
    await request.get("http://127.0.0.1:3301/test/decisions")
  ).json();
  expect(decisions[0].id).toBe(submittedReadings[0].id);
  expect(external).toEqual([]);
});

test("correction cancellation restores focus and a conflict preserves the edited local time", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 3, correction: true },
  });
  await page.goto("/my-readings");
  const trigger = page.getByRole("button", { name: "Revise reading" });
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".reading-time summary").click();
  await expect(
    dialog.getByLabel("Observation time", { exact: true }),
  ).toHaveValue("2026-11-04T13:00:37");
  await dialog
    .getByLabel("Observation time", { exact: true })
    .fill("2026-11-04T13:05:42");
  let sent: Record<string, unknown> = {};
  await page.route("**/api/submissions", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({
      status: 409,
      json: { error: "A revision already exists. Refresh your readings." },
    });
  });
  await dialog.getByRole("button", { name: "Resubmit for review" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "A revision already exists",
  );
  await expect(
    dialog.getByLabel("Observation time", { exact: true }),
  ).toHaveValue("2026-11-04T13:05:42");
  expect(sent.observedAt).toBe("2026-11-04T02:05:42.000Z");
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});
