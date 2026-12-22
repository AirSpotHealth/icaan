import { test, expect } from "@playwright/test";

test("signed-in organization settings keep integration secrets and forms out of the overview", async ({
  context,
  page,
}, info) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/account$/);
  await page.request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 6 },
  });
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      url: "http://127.0.0.1:3300",
      httpOnly: true,
    },
  ]);
  await page.route("**/api/profile", (r) =>
    r.fulfill({
      json: { profile: { username: "reviewer", displayName: "Test Reviewer" } },
    }),
  );
  await page.goto("/organizations");
  await expect(
    page.getByRole("heading", { name: "Sensor Collective" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Mobile app integration|Generate handoff key|AES-256/i),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Manage", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "API keys", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "API connections" }),
  ).toBeVisible();
  await expect(page.getByText("Generate API key")).toBeHidden();
  await expect(page.getByText("Organization ID")).toBeHidden();
  const fits = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  await fits();
  await page.screenshot({ path: info.outputPath("org.png"), fullPage: true });
  await page.getByText("Create API key", { exact: true }).click();
  await expect(page.getByText("Generate API key")).toBeVisible();
  await fits();
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await menu.click();
  }
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText("Sensor Collective")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Recent readings" }),
  ).toBeVisible();
  await expect(
    page.locator("main section").first().getByRole("listitem"),
  ).toHaveCount(5);
  await fits();
  await page.screenshot({
    path: info.outputPath("dashboard.png"),
    fullPage: true,
  });
  for (const route of ["account", "my-readings", "review"]) {
    await page.goto("/" + route);
    await page.getByRole("heading").first().waitFor();
    await page.screenshot({
      path: info.outputPath(route + ".png"),
      fullPage: true,
    });
    await fits();
  }
});

test("preferences persist and search covers older readings", async ({
  page,
  context,
  request,
}, info) => {
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { readings: 33 },
  });
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      url: "http://127.0.0.1:3300",
      httpOnly: true,
    },
  ]);
  await page.route("**/api/profile", (r) =>
    r.fulfill({
      json: { profile: { username: "reviewer", displayName: "Test Reviewer" } },
    }),
  );
  await page.goto("/account");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Preferences").click();
  await page.getByLabel("Temperature").selectOption("°F");
  await page.getByLabel("Appearance").selectOption("Warm");
  await page.reload();
  await button("Preferences").click();
  await expect(page.getByLabel("Appearance")).toHaveValue("Warm");
  await button("Notifications").click();
  await page.getByRole("switch", { name: "Reading published" }).uncheck();
  await page.goto("/dashboard");
  await button("Updates").click();
  await expect(
    page.getByText("Isolated review fixture 2", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.locator('a[href*="status=published"]')).toHaveCount(1);
  await page.goto("/my-readings");
  await page.getByLabel("Search readings").fill("fixture 29");
  await expect(page.locator(".reading-row")).toHaveCount(1);
  await page.getByLabel("Filter by status").selectOption("published");
  await expect(
    page.getByText("No readings match these filters."),
  ).toBeVisible();
  await button("Clear").click();
  for (const width of [320, 390, 680, 901, 1055, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(page.locator(".reading-row").first()).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    const number = await page.locator(".reading-number").first().boundingBox();
    const status = await page
      .getByText("Published", { exact: true })
      .filter({ visible: true })
      .first()
      .boundingBox();
    expect(
      number &&
        status &&
        (number.y + number.height <= status.y + 1 ||
          number.x + number.width <= status.x + 1),
    ).toBeTruthy();
  }
  await page.setViewportSize({ width: 901, height: 812 });
  await page.screenshot({ path: info.outputPath("medium.png") });
  await button("Isolated review fixture 1").click();
  await expect(page.getByRole("dialog")).toContainText("72.5 °F");
  await page.screenshot({ path: info.outputPath("drawer.png") });
  await page.keyboard.press("Escape");
  await expect(button("Isolated review fixture 1")).toBeFocused();
});
