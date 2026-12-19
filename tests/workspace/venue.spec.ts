import { test, expect } from "@playwright/test";

test("public venue page shows optional values and units without placeholders or map requests", async ({
  page,
  context,
  request,
}) => {
  // Browser API origin is compiled into the build. Redirect only the fixture
  // venue paths to the isolated API instead of touching the running preview.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin === "http://localhost:8080" &&
      url.pathname.startsWith(
        "/api/v1/venues/22222222-2222-4222-8222-222222222222",
      )
    ) {
      url.hostname = "127.0.0.1";
      url.port = "3301";
      const response = await route.fetch({ url: url.toString() });
      return route.fulfill({ response });
    }
    return url.hostname === "127.0.0.1" ? route.continue() : route.abort();
  });
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { publicMetrics: true },
  });
  const external: string[] = [];
  page.on("request", (req) => {
    if (!["127.0.0.1", "localhost"].includes(new URL(req.url()).hostname))
      external.push(new URL(req.url()).hostname);
  });
  await page.goto("/venues/22222222-2222-4222-8222-222222222222");
  await expect(
    page.getByRole("heading", { name: "Isolated published location" }),
  ).toBeVisible();
  const values = page.getByRole("definition");
  await expect(values).toHaveCount(3);
  await expect(values.nth(0)).toHaveText("22.5 °C");
  await expect(values.nth(1)).toHaveText("0 %");
  await expect(values.nth(2)).toHaveText("0 µg/m³");
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const latest = page.getByRole("region", {
      name: "Latest reading",
      exact: true,
    });
    expect(
      await latest.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (test.info().project.name === "desktop" && [320, 1440].includes(width)) {
      await page.screenshot({
        path: `artifacts/venue-redesign-${width}.png`,
        fullPage: true,
      });
    }
  }
  await page.screenshot({
    path: `artifacts/venue-metrics-${test.info().project.name}.png`,
    fullPage: true,
  });
  await request.post("http://127.0.0.1:3301/test/reset", {
    data: { publicMetrics: false },
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Latest CO₂ reading" }),
  ).toBeVisible();
  await expect(values).toHaveCount(0);
  await expect(page.getByRole("term", { name: "Temperature" })).toHaveCount(0);
  expect(external).toEqual([]);
});
