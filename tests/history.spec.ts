import { test, expect, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/venues/*", async (route) => {
    const response = await route.fetch();
    const venue = await response.json();
    await route.fulfill({
      json: {
        ...venue,
        name: "Isolated chart fixture",
        address: "Synthetic history · browser test only",
      },
    });
  });
  await page.route(
    /https:\/\/([^/]+\.)?(mapbox\.com|mapbox\.cn|geoapify\.com)\//,
    (route) => route.abort(),
  );
  await page.route("**/api/v1/search?*", (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("external", "false");
    return route.continue({ url: url.toString() });
  });
});
async function openHistory(page: Page) {
  await page.goto("/");
  await page.getByLabel("Find a place").fill("Konsum");
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  await page.getByText("View recent history", { exact: true }).click();
  return page.getByRole("region", { name: "Reading history", exact: true });
}

// Explicit isolated history responses, visibly labelled in the detail panel.
// Venue selection uses approved local data without modifying stored records.
test("history supports weighted summaries, keyboard inspection and missing hours", async ({
  page,
}) => {
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    const end = Date.parse(
      new URL(route.request().url()).searchParams.get("to")!,
    );
    const rows = [
      [4, 800, 10],
      [3, 1000, 1],
      [1, 600, 2],
    ].map(([hours, co2, count]) => ({
      time: new Date(end - hours * 3600000).toISOString(),
      co2,
      count,
    }));
    return route.fulfill({ json: rows });
  });
  const history = await openHistory(page);
  await expect(history.locator(".history-summary")).toContainText("785 ppm");
  await expect(history.locator("polyline")).toHaveCount(1);
  await expect(history.locator(".history-point")).toHaveCount(1);
  await expect(history.locator("table")).toHaveCount(0);
  const chart = history.getByRole("group", { name: /CO₂ history chart/ });
  await chart.focus();
  await page.keyboard.press("Home");
  await expect(history.locator(".history-inspection strong")).toHaveText(
    "800 ppm",
  );
  await page.keyboard.press("ArrowRight");
  await expect(history.locator(".history-inspection strong")).toHaveText(
    "1,000 ppm",
  );
  await page.keyboard.press("End");
  await expect(history.locator(".history-inspection strong")).toHaveText(
    "600 ppm",
  );
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  await expect(history.getByRole("row")).toHaveCount(4);
  await expect(history.getByRole("table")).toContainText(
    "Hourly averages, not individual sensor samples",
  );
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test("period changes clear old charts and support empty and retry states", async ({
  page,
}) => {
  const spans: number[] = [];
  let monthlyAttempts = 0;
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const end = Date.parse(query.get("to")!);
    const days = (end - Date.parse(query.get("from")!)) / 86400000;
    spans.push(days);
    if (days === 1) return route.fulfill({ json: [] });
    if (days === 30 && monthlyAttempts++ === 0)
      return route.fulfill({
        status: 503,
        json: { error: { code: "fixture", message: "Isolated outage" } },
      });
    return route.fulfill({
      json: [
        { time: new Date(end - 3600000).toISOString(), co2: 700, count: 3 },
      ],
    });
  });
  const history = await openHistory(page);
  await expect(history.locator("svg")).toBeVisible();
  await history.getByRole("button", { name: "24 hours", exact: true }).click();
  await expect(history.getByRole("status")).toHaveText(
    "No readings in this period.",
  );
  await expect(history.locator("svg")).toHaveCount(0);
  await history.getByRole("button", { name: "30 days", exact: true }).click();
  await expect(history.getByRole("alert")).toContainText(
    "History could not be loaded",
  );
  await history.getByRole("button", { name: "Try again" }).click();
  await expect(history.locator("svg")).toBeVisible();
  expect(spans).toEqual([7, 1, 30, 30]);
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
});

test("a full month keeps the chart small and mounts the data table only on demand", async ({
  page,
}) => {
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const start = Date.parse(query.get("from")!);
    const hours = (Date.parse(query.get("to")!) - start) / 3600000;
    return route.fulfill({
      json: Array.from({ length: hours }, (_, hour) => ({
        time: new Date(start + hour * 3600000).toISOString(),
        co2: 700 + (hour % 80),
        count: 60,
      })),
    });
  });
  const history = await openHistory(page);
  await history.getByRole("button", { name: "30 days", exact: true }).click();
  await expect(history.locator(".history-summary")).toContainText(
    "43,200 samples across 720 hours",
  );
  await expect(history.locator("polyline")).toHaveCount(1);
  await expect(history.locator("circle")).toHaveCount(1);
  await expect(history.locator("tbody tr")).toHaveCount(0);
  await history.locator(".history-inspection").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `artifacts/history-${test.info().project.name}.png`,
    fullPage: true,
  });
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  await expect(history.locator("tbody tr")).toHaveCount(720);
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  await expect(history.locator("tbody tr")).toHaveCount(0);
});

test("measurement switching uses independent counts, gaps and units without another request", async ({
  page,
}) => {
  let requests = 0;
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    requests++;
    const end = Date.parse(
      new URL(route.request().url()).searchParams.get("to")!,
    );
    return route.fulfill({
      json: [
        {
          time: new Date(end - 4 * 3600000).toISOString(),
          co2: 800,
          count: 60,
          temperature: -5,
          temperatureCount: 2,
          humidity: 0,
          humidityCount: 1,
        },
        {
          time: new Date(end - 3 * 3600000).toISOString(),
          co2: 800,
          count: 60,
        },
        {
          time: new Date(end - 2 * 3600000).toISOString(),
          co2: 800,
          count: 60,
          temperature: 10,
          temperatureCount: 1,
        },
      ],
    });
  });
  const history = await openHistory(page);
  const measurement = history.getByRole("combobox", {
    name: "Measurement",
    exact: true,
  });
  await expect(history.locator(".history-summary")).toContainText(
    "180 samples",
  );
  await measurement.selectOption("temperature");
  await expect(
    history.getByRole("heading", { name: "Temperature history" }),
  ).toBeVisible();
  await expect(history.locator(".history-summary")).toContainText(
    "0 °C average",
  );
  await expect(history.locator(".history-summary")).toContainText(
    "3 samples across 2 hours",
  );
  await expect(history.locator(".history-plot")).toHaveCount(1);
  await expect(history.locator("polyline")).toHaveCount(0);
  await expect(history.locator(".history-point")).toHaveCount(2);
  const plot = history.getByRole("group", {
    name: /Temperature history chart/,
  });
  await plot.focus();
  await page.keyboard.press("Home");
  await expect(history.locator(".history-inspection strong")).toHaveText(
    "-5 °C",
  );
  await expect(history.locator("svg")).toHaveAttribute(
    "aria-label",
    "Hourly mean Temperature in °C",
  );
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  await expect(
    history.getByRole("columnheader", { name: "Temperature (°C)" }),
  ).toBeVisible();
  await expect(history.locator("tbody tr")).toHaveCount(2);
  await measurement.selectOption("humidity");
  await expect(history.locator("table")).toHaveCount(0);
  await expect(history.locator(".history-inspection strong")).toHaveText("0 %");
  await expect(history.locator(".history-summary")).toContainText(
    "1 sample across 1 hour",
  );
  await measurement.selectOption("pm25");
  await expect(history.getByRole("status")).toHaveText(
    "No PM₂.₅ measurements in this period.",
  );
  await expect(history.locator("svg")).toHaveCount(0);
  await measurement.selectOption("temperature");
  await expect(history.locator(".history-table")).not.toHaveAttribute("open");
  await expect(history.locator("table")).toHaveCount(0);
  expect(requests).toBe(1);
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({
    width: test.info().project.name === "mobile" ? 390 : 1440,
    height: 900,
  });
  await history.locator(".history-inspection").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `artifacts/history-temperature-${test.info().project.name}.png`,
  });
});

test("location name and contribution stay reachable while browsing a long history", async ({
  page,
}) => {
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  let styles = 0;
  page.on("request", (request) => {
    if (request.url().includes("/styles/v1/")) styles++;
  });
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    const end = Date.parse(
      new URL(route.request().url()).searchParams.get("to")!,
    );
    return route.fulfill({
      json: Array.from({ length: 24 }, (_, hour) => ({
        time: new Date(end - (24 - hour) * 3600000).toISOString(),
        co2: 700 + hour,
        count: 60,
      })),
    });
  });
  const history = await openHistory(page);
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  await expect(history.locator("tbody tr")).toHaveCount(24);
  const panel = page.getByRole("complementary", { name: "Location details" });
  const body = panel.getByRole("region", {
    name: "Readings and history",
    exact: true,
  });
  const close = panel.getByRole("button", { name: "Close location details" });
  const add = panel.getByRole("button", { name: "Add a reading here" });
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
    await body.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(panel.locator("header h2")).toBeInViewport();
    await expect(close).toBeInViewport();
    await expect(add).toBeInViewport();
    const b = (await body.boundingBox())!,
      h = (await panel.locator("header").boundingBox())!,
      f = (await add.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(h.y + h.height - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(f.y + 1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({
    width: test.info().project.name === "mobile" ? 390 : 1440,
    height: 900,
  });
  await body.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await page.screenshot({
    path: `artifacts/location-persistent-controls-${test.info().project.name}.png`,
  });
  await add.click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panel.locator("header h2")).toHaveText("Isolated chart fixture");
  await expect(close).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(styles).toBe(1);
  await close.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByLabel("Find a place")).toBeFocused();
});
