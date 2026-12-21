import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";

// Isolated public projections: no writes, identity service or mapping-provider calls.
async function fixture(page: Page) {
  const state = {
    point: {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Isolated live location",
      address: "Browser fixture only",
      latitude: 0,
      longitude: 0,
      co2: 700,
      observedAt: "2026-11-04T01:15:00Z",
      revision: 1,
    },
    metrics: {
      temperature: undefined as number | undefined,
      humidity: undefined as number | undefined,
      pm25: undefined as number | undefined,
    },
    credit: undefined as
      | undefined
      | {
          originalSource: string;
          method: string;
          contributor: string;
          venueSources: string[];
        },
    status: 200,
    returnedRevision: undefined as number | undefined,
    returnedCO2: undefined as number | undefined,
    styleLoads: 0,
    requests: [] as number[],
    historyRequests: 0,
    socket: undefined as WebSocketRoute | undefined,
    lastSubscription: 0,
  };
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    state.styleLoads++;
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.route("**/api/v1/map/**", (route) =>
    route.request().url().includes("/tiles/")
      ? route.fulfill({
          contentType: "application/vnd.mapbox-vector-tile",
          body: Buffer.alloc(0),
        })
      : route.fulfill({
          json: {
            revision: state.point.revision,
            points: [state.point],
            truncated: false,
          },
        }),
  );
  await page.route("**/api/v1/search?*", (route) =>
    route.fulfill({
      json: { venues: [state.point], places: [], externalStatus: "disabled" },
    }),
  );
  await page.route("**/api/v1/venues/*", (route) => {
    state.requests.push(Date.now());
    return route.fulfill({
      status: state.status,
      json:
        state.status === 200
          ? {
              ...state.point,
              ...state.metrics,
              credit: state.credit,
              revision: state.returnedRevision ?? state.point.revision,
              co2: state.returnedCO2 ?? state.point.co2,
            }
          : { error: { code: "fixture", message: "Isolated error" } },
    });
  });
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    state.historyRequests++;
    return route.fulfill({
      json: [
        {
          time: "2026-11-04T01:00:00Z",
          co2: state.point.co2,
          count: state.point.revision,
          ...state.metrics,
          temperatureCount: state.metrics.temperature === undefined ? 0 : 1,
          humidityCount: state.metrics.humidity === undefined ? 0 : 1,
          pm25Count: state.metrics.pm25 === undefined ? 0 : 1,
        },
      ],
    });
  });
  await page.routeWebSocket("**/api/v1/live?*", (socket) => {
    state.socket = socket;
    state.lastSubscription = Date.now();
    socket.send(
      JSON.stringify({
        type: "snapshot",
        revision: state.point.revision,
        resync: false,
        count: 1,
        points: [state.point],
      }),
    );
  });
  function change(co2: number, resync = false, other = false) {
    state.point = { ...state.point, co2, revision: state.point.revision + 1 };
    state.socket!.send(
      JSON.stringify({
        type: "delta",
        revision: state.point.revision,
        resync,
        count: state.status === 404 ? 0 : 1,
        points: resync
          ? []
          : [{ ...state.point, ...(other ? { id: "other-location" } : {}) }],
      }),
    );
  }
  async function open(metric?: string) {
    await page.goto(
      metric ? `/?view=1&lng=0&lat=0&zoom=15&metric=${metric}` : "/",
    );
    await expect(page.locator(".map-stage")).toHaveAttribute(
      "data-connection",
      "Live · connected",
    );
    await page.getByLabel("Find a place").fill("Isolated");
    await page
      .getByRole("option")
      .filter({ hasText: state.point.name })
      .click();
    return page.getByRole("complementary", { name: "Location details" });
  }
  return { state, change, open };
}

test("selected detail catches up from a fresh snapshot after the socket reconnects", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { state, open } = await fixture(page);
  const detail = await open("co2");
  await expect(detail.locator(".detail-value strong")).toHaveText("700");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  // Opening the detail sheet changes camera padding and replaces the viewport
  // socket. Disconnect the settled subscription so this exercises the retry.
  const selectedAt = Date.now();
  await expect
    .poll(() => Date.now() - Math.max(selectedAt, state.lastSubscription))
    .toBeGreaterThan(600);
  const disconnected = state.socket!;
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  state.point = { ...state.point, co2: 850, revision: 2 };
  await disconnected.close({ code: 1011, reason: "Isolated disconnect" });
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Reconnecting · readings may be stale",
  );
  await expect(detail.locator(".detail-value strong")).toHaveText("850");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  expect(state.socket).not.toBe(disconnected);
  expect(state.styleLoads).toBe(1);
});

test("selected reading and open history follow live changes without remounting or request floods", async ({
  page,
}) => {
  const { state, change, open } = await fixture(page);
  const panel = await open();
  await expect(panel.locator(".detail-value strong")).toHaveText("700");
  await panel.getByText("View recent history", { exact: true }).click();
  const history = panel.getByRole("region", {
    name: "Reading history",
    exact: true,
  });
  await expect(history.locator(".history-summary strong")).toHaveText(
    "700 ppm",
  );
  await history
    .getByText("View measurements as a table", { exact: true })
    .click();
  const table = history.getByRole("table");
  await expect(table).toBeVisible();
  const chart = history.getByRole("group", { name: /CO₂ history chart/ });
  await chart.focus();
  const before = state.requests.length;
  // Keep changes arriving faster than a debounce window: refresh must not starve.
  for (let i = 1; i <= 20; i++) {
    change(700 + i);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await expect(panel.locator(".detail-value strong")).toHaveText("720");
  await expect(history.locator(".history-summary strong")).toHaveText(
    "720 ppm",
  );
  await expect(table).toBeVisible();
  await expect(table).toContainText("720");
  await expect(chart).toBeFocused();
  expect(state.requests.length - before).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < state.requests.length; i++)
    expect(state.requests[i] - state.requests[i - 1]).toBeGreaterThanOrEqual(
      900,
    );
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
  expect(state.styleLoads).toBe(1);
  // A response can include 720 before the last socket delta is processed.
  // Let that queued refresh finish before isolating an unrelated venue.
  await page.waitForTimeout(1200);
  const quietCount = state.requests.length;
  change(721, false, true);
  await page.waitForTimeout(1200);
  expect(state.requests.length).toBe(quietCount);
  state.returnedRevision = 1;
  state.returnedCO2 = 100;
  change(730);
  await expect.poll(() => state.requests.length).toBeGreaterThan(quietCount);
  // A completed history refresh proves the older detail response was processed.
  await expect(history.locator(".history-summary strong")).toHaveText(
    "730 ppm",
  );
  await expect(panel.locator(".detail-value strong")).toHaveText("720");
  state.returnedRevision = undefined;
  state.returnedCO2 = undefined;
  change(740);
  await expect(panel.locator(".detail-value strong")).toHaveText("740");
});

test("detail refresh can recover and removes withdrawn readings and history", async ({
  page,
}) => {
  const { state, change, open } = await fixture(page);
  state.status = 503;
  const panel = await open();
  await expect(panel.getByRole("alert")).toContainText("Could not refresh");
  state.status = 200;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.locator(".detail-value strong")).toHaveText("700");
  await panel.getByText("View recent history", { exact: true }).click();
  await expect(panel.locator(".history-summary strong")).toHaveText("700 ppm");
  state.status = 503;
  change(710);
  await expect(panel.getByRole("alert")).toContainText(
    "Showing the earlier reading",
  );
  await expect(panel.locator(".detail-value strong")).toHaveText("700");
  state.status = 404;
  change(710, true);
  await expect(panel.getByRole("alert")).toContainText("no longer available");
  await expect(panel.locator(".detail-value")).toHaveCount(0);
  await expect(panel.locator(".history")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Add a reading here" }),
  ).toHaveCount(0);
});

test("published detail shows optional measurements from one observation and clears absent replacements", async ({
  page,
}) => {
  const { state, change, open } = await fixture(page);
  state.metrics = { temperature: 22.5, humidity: 0, pm25: 0 };
  const panel = await open();
  const metrics = panel.getByRole("definition");
  await expect(metrics).toHaveCount(3);
  await expect(metrics.nth(0)).toHaveText("22.5 °C");
  await expect(metrics.nth(1)).toHaveText("0 %");
  await expect(metrics.nth(2)).toHaveText("0 µg/m³");
  if (test.info().project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 740 });
  const action = panel.getByRole("button", { name: "Add a reading here" });
  const panelBox = (await panel.boundingBox())!;
  const actionBox = (await action.boundingBox())!;
  expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(
    panelBox.y + panelBox.height,
  );
  await page.screenshot({
    path: `artifacts/location-metrics-${test.info().project.name}.png`,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  state.metrics = {
    temperature: undefined,
    humidity: undefined,
    pm25: undefined,
  };
  change(750);
  await expect(panel.locator(".detail-value strong")).toHaveText("750");
  await expect(metrics).toHaveCount(0);
  state.metrics = { temperature: -5, humidity: undefined, pm25: 7.25 };
  change(760);
  await expect(metrics).toHaveCount(2);
  await expect(metrics.nth(0)).toHaveText("-5 °C");
  await expect(metrics.nth(1)).toHaveText("7.25 µg/m³");
  expect(state.styleLoads).toBe(1);
});

for (const [metric, label, value, unit] of [
  ["temperature", "Temperature", "-5", "°C"],
  ["humidity", "Humidity", "0", "%"],
  ["pm25", "PM₂.₅", "7.3", "µg/m³"],
] as const) {
  test(`selected ${metric} leads location details and history without losing other readings`, async ({
    page,
  }) => {
    const { state, change, open } = await fixture(page);
    state.metrics = { temperature: -5, humidity: 0, pm25: 7.25 };
    if (test.info().project.name === "mobile")
      await page.setViewportSize({ width: 320, height: 740 });
    const panel = await open(metric);
    await expect(panel.locator(".detail-label")).toHaveText(
      `Latest ${label} reading`,
    );
    await expect(panel.locator(".detail-value strong")).toHaveText(value);
    await expect(panel.locator(".detail-value span")).toHaveText(unit);
    await expect(panel.getByRole("definition")).toHaveCount(3);
    await expect(panel.getByRole("definition").first()).toHaveText("700 ppm");
    await page.screenshot({
      path: `artifacts/location-${metric}-${test.info().project.name}.png`,
      scale: "css",
    });

    await panel.getByText("View recent history", { exact: true }).click();
    await expect(panel.getByLabel("Measurement", { exact: true })).toHaveValue(
      metric,
    );
    await expect(panel.locator(".history-summary strong")).toHaveText(
      `${value} ${unit}`,
    );
    if (test.info().project.name === "mobile")
      await page.setViewportSize({ width: 320, height: 740 });
    const action = panel.getByRole("button", { name: "Add a reading here" });
    const panelBox = (await panel.boundingBox())!;
    const actionBox = (await action.boundingBox())!;
    expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(
      panelBox.y + panelBox.height,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
    await panel.getByText("View recent history", { exact: true }).click();
    state.metrics[metric] = undefined;
    change(750);
    await expect(panel.locator(".detail-missing")).toContainText(
      "value in this reading",
    );
    await expect(panel.locator(".detail-value")).toHaveCount(0);
    await expect(panel.getByRole("definition").first()).toHaveText("750 ppm");
    expect(state.styleLoads).toBe(1);
    await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
  });
}

test("long place names and addresses keep reading and contribution controls reachable", async ({
  page,
}) => {
  const { state, open } = await fixture(page);
  state.point.name = "Isolated long place name ".repeat(7).slice(0, 160);
  state.point.address =
    "Isolated address with a long street and building description "
      .repeat(6)
      .slice(0, 300);
  await page.setViewportSize({ width: 320, height: 568 });
  const panel = await open();
  await expect(panel.getByRole("heading")).toHaveAttribute(
    "title",
    state.point.name,
  );
  await expect(panel.locator(".location-detail-heading p")).toHaveAttribute(
    "title",
    state.point.address,
  );
  const body = (await panel.locator(".location-detail-body").boundingBox())!;
  expect(body.height).toBeGreaterThan(40);
  const action = panel.getByRole("button", { name: "Add a reading here" });
  await expect(action).toBeInViewport();
  await action.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
});

test("WP2 public place without readings invites a contribution", async ({
  page,
}) => {
  const { state, open } = await fixture(page);
  await page.route("**/api/v1/venues/*", (route) =>
    route.fulfill({
      json: {
        ...state.point,
        co2: undefined,
        observedAt: undefined,
        revision: 0,
      },
    }),
  );
  const detail = await open();
  await expect(detail.getByText("No readings yet")).toBeVisible();
  await detail.getByRole("button", { name: "Add a reading here" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(state.historyRequests).toBe(0);
});

test("expired latest still offers the retained hourly history", async ({
  page,
}) => {
  const { state, open } = await fixture(page);
  await page.route("**/api/v1/venues/*", (route) =>
    route.fulfill({
      json: {
        ...state.point,
        co2: undefined,
        observedAt: undefined,
        summaryHour: "2026-11-04T01:00:00Z",
        revision: 0,
      },
    }),
  );
  const panel = await open();
  await expect(panel.getByText("Historical summaries only")).toBeVisible();
  await expect(panel.locator(".history-summary strong")).toHaveText("700 ppm");
  await expect(panel.getByText("No readings yet")).toHaveCount(0);
  await expect(panel.locator(".detail-value")).toHaveCount(0);
});

test("WP2 custom UTC range follows history pages and weights daily averages", async ({
  page,
}) => {
  const { open } = await fixture(page);
  const detail = await open();
  await detail.getByText("View recent history").click();
  await detail.getByText("Custom dates").click();
  await detail.getByLabel("From (UTC)").fill("2026-10-01");
  await detail.getByLabel("Through (UTC)").fill("2026-11-04");
  await page.route("**/api/v1/venues/*/history?*", (route) => {
    const first = new URL(route.request().url()).searchParams
      .get("from")
      ?.startsWith("2026-10-01");
    return route.fulfill({
      headers: first
        ? {
            "X-Next-Cursor": "2026-11-01T00:00:00Z",
            "Access-Control-Expose-Headers": "X-Next-Cursor",
          }
        : {},
      json: first
        ? [
            { time: "2026-10-01T00:00:00Z", co2: 600, count: 2 },
            { time: "2026-10-01T01:00:00Z", co2: 900, count: 1 },
          ]
        : [{ time: "2026-11-02T00:00:00Z", co2: 1100, count: 1 }],
    });
  });
  await detail.getByRole("button", { name: "Apply dates" }).click();
  await expect(detail.locator(".history-summary")).toContainText("800 ppm");
  await expect(detail.locator(".history-summary")).toContainText(
    "4 samples across 2 days",
  );
  await expect(detail.locator("polyline")).toHaveCount(0);
});

test("source attribution distinguishes the contributor and other venue history", async ({
  page,
}) => {
  const { state, open } = await fixture(page);
  state.credit = {
    originalSource: "Raven Clean Air Map",
    method: "CSV import",
    contributor: "AirSpot",
    venueSources: ["Raven Clean Air Map", "IndoorCO2Map"],
  };
  const detail = await open("co2");
  const credit = detail.getByRole("group", { name: "Reading attribution" });
  await expect(credit).toContainText("Raven Clean Air Map");
  await expect(credit).toContainText("Contributed by AirSpot");
  await expect(credit).toContainText(
    "Other sources at this venue · IndoorCO2Map",
  );
});
