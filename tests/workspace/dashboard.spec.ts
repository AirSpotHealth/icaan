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
