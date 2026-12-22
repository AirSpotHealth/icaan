import { test, expect } from "@playwright/test";
test.use({ timezoneId: "Australia/Sydney" });
test.beforeEach(async ({ context, request }) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { count: 2 },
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
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" ? route.continue() : route.abort();
  });
});
test("review keeps feedback across selections and refresh, then advances after publication", async ({
  page,
  request,
}) => {
  const external: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).hostname !== "127.0.0.1") external.push(r.url());
  });
  await page.goto("/review");
  const inbox = page.getByRole("navigation", {
    name: "Readings awaiting review",
  });
  const observed = page.locator(".review-measurement time");
  await expect(observed).toHaveAttribute("datetime", "2026-11-04T02:00:00Z");
  await expect(observed).toContainText("4 Nov 2026");
  await expect(observed).toContainText("02:00 UTC");
  await expect(inbox.locator("time").first()).toHaveText(
    await observed.innerText(),
  );
  await expect(page.locator("textarea")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Publish reading" }),
  ).toBeDisabled();
  await page
    .getByLabel("Feedback to contributor")
    .fill("Checked the sensor and observation time.");
  await page.getByLabel("I checked").check();
  await inbox.getByRole("button", { name: /fixture 2/ }).click();
  await expect(
    page.getByRole("heading", { name: "Isolated review fixture 2" }),
  ).toBeFocused();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue("");
  await expect(page.getByLabel("I checked")).not.toBeChecked();
  await inbox.getByRole("button", { name: /fixture 1/ }).click();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Checked the sensor and observation time.",
  );
  await page.getByRole("button", { name: "Refresh queue" }).click();
  await expect(page.getByRole("status")).toContainText("Queue updated");
  await expect(page.getByLabel("I checked")).toBeChecked();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Checked the sensor and observation time.",
  );
  await page.screenshot({
    path: `artifacts/review-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Publish reading" }).click();
  await expect(page.getByRole("status")).toContainText("fixture 1: published");
  await expect(
    page.getByRole("heading", { name: "Isolated review fixture 2" }),
  ).toBeFocused();
  await expect(page.getByLabel("I checked")).not.toBeChecked();
  const decisions = await (
    await request.get("http://127.0.0.1:3301/test/decisions")
  ).json();
  expect(decisions).toEqual([
    {
      subject: "11111111-1111-4111-8111-111111111111",
      id: "00000000-0000-4000-8000-000000000001",
      decision: "published",
      note: "Checked the sensor and observation time.",
    },
  ]);
  expect(external).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("decline requires feedback and a failed save preserves the decision for retry", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { count: 1, failNext: true },
  });
  await page.goto("/review");
  await page.getByRole("button", { name: "Decline with feedback" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Add a reason",
  );
  await expect(page.getByLabel("Feedback to contributor")).toBeFocused();
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([]);
  await page
    .getByLabel("Feedback to contributor")
    .fill("Please correct the observation time.");
  await page.getByRole("button", { name: "Decline with feedback" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Temporary test outage",
  );
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Please correct the observation time.",
  );
  await page.getByRole("button", { name: "Decline with feedback" }).click();
  await expect(page.getByRole("status")).toContainText("declined");
  await expect(
    page.getByRole("button", { name: "Check for more" }),
  ).toBeFocused();
  const decisions = await (
    await request.get("http://127.0.0.1:3301/test/decisions")
  ).json();
  expect(decisions).toHaveLength(2);
  expect(decisions[0]).toEqual(decisions[1]);
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { count: 1 },
  });
  await page.getByRole("button", { name: "Check for more" }).click();
  await expect(
    page.getByRole("heading", { name: "Isolated review fixture 1" }),
  ).toBeVisible();
});
test("refresh enforces access and never replaces feedback with an error response", async ({
  page,
  context,
}) => {
  await page.goto("/review");
  await page.getByLabel("Feedback to contributor").fill("Unfinished feedback");
  await context.clearCookies();
  await page.getByRole("button", { name: "Refresh queue" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "session has expired",
  );
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Unfinished feedback",
  );
  const denied = await page.request.get("/api/review");
  expect(denied.status()).toBe(401);
  expect(denied.headers()["cache-control"]).toBe("no-store");
  await page.reload();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Sign in with your reviewer",
  );
  await expect(page.locator("textarea")).toHaveCount(0);
});
test("reviewers browse beyond 100 readings, keep drafts and recover a failed page", async ({
  page,
  request,
}) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { count: 105, failReviewPage: true },
  });
  await page.goto("/review");
  const inbox = page.getByRole("navigation", {
    name: "Readings awaiting review",
  });
  const paging = page.getByRole("navigation", { name: "Review pages" });
  await expect(inbox.getByRole("button")).toHaveCount(25);
  await page
    .getByLabel("Feedback to contributor")
    .fill("Keep this first-page note");
  await page.getByLabel("I checked").check();
  await page.getByRole("button", { name: "Next review page" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "review-page outage",
  );
  await expect(paging).toContainText("Page 1");
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Keep this first-page note",
  );
  for (let number = 2; number <= 5; number++) {
    await page.getByRole("button", { name: "Next review page" }).click();
    await expect(paging).toContainText(`Page ${number}`);
    await expect(
      page.getByRole("heading", {
        name: `Isolated review fixture ${(number - 1) * 25 + 1}`,
        exact: true,
      }),
    ).toBeFocused();
  }
  await expect(inbox.getByRole("button")).toHaveCount(5);
  await expect(page.locator("textarea")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Next review page" }),
  ).toBeDisabled();
  expect(
    await (await request.get("http://127.0.0.1:3301/test/decisions")).json(),
  ).toEqual([]);
  await page.getByLabel("Feedback to contributor").fill("Later-page note");
  await page.getByRole("button", { name: "Previous review page" }).click();
  await expect(paging).toContainText("Page 4");
  await page.getByRole("button", { name: "Next review page" }).click();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Later-page note",
  );
  await page.getByRole("button", { name: "Return to oldest readings" }).click();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Keep this first-page note",
  );
  await expect(page.getByLabel("I checked")).toBeChecked();
  // Deciding a page's final row removes the cursor anchor, not the next page.
  await inbox.getByRole("button", { name: /fixture 25 / }).click();
  await page.getByLabel("I checked").check();
  await page.getByRole("button", { name: "Publish reading" }).click();
  await expect(inbox.getByRole("button")).toHaveCount(24);
  await page.getByRole("button", { name: "Next review page" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Isolated review fixture 26",
      exact: true,
    }),
  ).toBeFocused();
  const listBox = (await inbox.boundingBox())!;
  const selectedBox = (await inbox
    .locator('[aria-current="true"]')
    .boundingBox())!;
  expect(selectedBox.y).toBeGreaterThanOrEqual(listBox.y);
  expect(selectedBox.y + selectedBox.height).toBeLessThanOrEqual(
    listBox.y + listBox.height,
  );
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `artifacts/review-pages-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("a failed application inbox offers retry and leaves reading review usable", async ({
  page,
}) => {
  let offline = true;
  await page.route("**/api/review/organizations", (r) =>
    offline ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: [] }),
  );
  await page.goto("/review");
  const retry = page.getByRole("button", { name: "Retry applications" });
  await page.getByLabel("Feedback to contributor").fill("Keep this draft");
  await page.getByRole("button", { name: "Applications", exact: true }).click();
  await expect(retry).toBeVisible();
  offline = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await page.getByRole("button", { name: "Readings", exact: true }).click();
  await expect(page.getByLabel("Feedback to contributor")).toHaveValue(
    "Keep this draft",
  );
});
