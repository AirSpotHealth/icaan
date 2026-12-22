import { test, expect } from "@playwright/test";

test("signed-in organization settings keep integration secrets and forms out of the overview", async ({
  context,
  page,
}, info) => {
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      url: "http://127.0.0.1:3300",
      httpOnly: true,
    },
  ]);
  await page.route("**/api/organizations", (r) =>
    r.fulfill({
      json: [
        {
          id: "00000000-0000-4000-8000-000000000123",
          name: "Sensor Collective",
          status: "approved",
          role: "owner",
          category: "community",
          devices: [],
          handoffKeys: [],
        },
      ],
    }),
  );
  await page.route("**/api/profile", (r) =>
    r.fulfill({
      json: { profile: { username: "reviewer", displayName: "Test Reviewer" } },
    }),
  );
  await page.goto("/organizations");
  await expect(
    page.getByRole("heading", { name: "Sensor Collective" }),
  ).toBeVisible();
  await expect(page.getByText("Generate handoff key")).toBeHidden();
  await expect(page.getByText("Generate device key")).toBeHidden();
  await expect(page.getByText("Organization ID")).toBeHidden();
  const fits = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  await fits();
  await page.screenshot({ path: info.outputPath("org.png"), fullPage: true });
  await page.getByText("Mobile app integration", { exact: true }).click();
  await expect(page.getByText("Generate handoff key")).toBeVisible();
  await page.getByText("Connect a sensor", { exact: true }).click();
  await expect(page.getByText("Generate device key")).toBeVisible();
  await fits();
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
