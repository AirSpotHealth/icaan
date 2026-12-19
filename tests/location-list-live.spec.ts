import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";

// Browser-only fixture: no records are written and all mapping traffic is intercepted.
async function fixture(page: Page) {
  let revision = 1;
  let requests = 0;
  let styles = 0;
  let stale = false;
  let unavailable = false;
  let delay = 150;
  let activeRequests = 0;
  let maxActiveRequests = 0;
  let points = Array.from({ length: 60 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    name: `Isolated location ${String(index + 1).padStart(2, "0")}`,
    address: "Browser fixture only",
    longitude: 151.2 + index / 10000,
    latitude: -33.88,
    co2: 800,
    observedAt: "2026-11-04T00:00:00Z",
    revision,
  }));
  let socket: WebSocketRoute;
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    styles++;
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.route("**/api/v1/map/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes("/tiles/")) return route.fulfill({ status: 204 });
    requests++;
    activeRequests++;
    maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
    const result = {
      revision: stale ? 0 : revision,
      truncated: false,
      points: points.map((p) => ({
        ...p,
        ...(url.searchParams.get("metric") === "humidity" ? { value: 0 } : {}),
      })),
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, delay));
      await route.fulfill(
        unavailable
          ? { status: 503, json: { error: "Isolated failure" } }
          : { json: result },
      );
    } finally {
      activeRequests--;
    }
  });
  await page.routeWebSocket("**/api/v1/live?*", (connection) => {
    socket = connection;
    socket.send(
      JSON.stringify({
        type: "snapshot",
        revision,
        count: points.length,
        resync: false,
        points: [],
      }),
    );
  });
  await page.goto("/?view=1&lng=151.2&lat=-33.88&zoom=13");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  await page.getByRole("button", { name: "List of locations" }).click();
  const list = page.getByRole("complementary", {
    name: "Locations in this area",
  });
  await expect(list.locator(".location-rows li")).toHaveCount(25);
  return {
    list,
    requests: () => requests,
    styles: () => styles,
    maxActiveRequests: () => maxActiveRequests,
    delay(value: number) {
      delay = value;
    },
    stale(value: boolean) {
      stale = value;
    },
    unavailable(value: boolean) {
      unavailable = value;
    },
    update() {
      revision++;
      points = points.map((point) => ({
        ...point,
        revision,
        co2: 800 + revision,
      }));
      socket.send(
        JSON.stringify({
          type: "delta",
          revision,
          count: points.length,
          resync: false,
          points: [points[0]],
        }),
      );
    },
    withdraw() {
      revision++;
      points = points.slice(0, 10);
      socket.send(
        JSON.stringify({
          type: "delta",
          revision,
          count: points.length,
          resync: true,
          points: [],
        }),
      );
    },
  };
}

test("continuous live changes cannot starve location-list refreshes", async ({
  page,
}) => {
  const f = await fixture(page);
  f.delay(650);
  const baseline = f.requests();
  const started = Date.now();
  let sent = 0;
  const timer = setInterval(() => {
    if (sent++ < 160) f.update();
  }, 50);
  try {
    await expect
      .poll(f.requests, { timeout: 4000 })
      .toBeGreaterThanOrEqual(baseline + 2);
    await expect(f.list.locator(".row-reading").first()).not.toHaveText(/800/);
    await expect(f.list.locator(".location-rows li")).toHaveCount(25);
    await expect(f.list.getByText("Updating locations…")).toHaveCount(0);
    expect(f.requests() - baseline).toBeLessThanOrEqual(
      Math.ceil((Date.now() - started) / 1000) + 1,
    );
    expect(sent).toBeGreaterThan(10);
    expect(f.maxActiveRequests()).toBe(1);
    expect(f.styles()).toBe(1);
    await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
  } finally {
    clearInterval(timer);
  }
});

test("pagination starts at the first row, survives live updates and clamps after withdrawal", async ({
  page,
}) => {
  if (test.info().project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 640 });
  const f = await fixture(page);
  await f.list.getByRole("button", { name: "Next", exact: true }).click();
  const first = f.list.locator(".location-rows button").first();
  await expect(first).toContainText("Isolated location 26");
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
  f.update();
  await expect(first.locator(".row-reading")).toContainText("802");
  await expect(first).toContainText("Isolated location 26");
  await page.screenshot({
    path: `artifacts/location-list-page-${test.info().project.name}.png`,
    scale: "css",
  });
  await f.list.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(first).toContainText("Isolated location 01");
  await expect(first).toBeFocused();
  await f.list.getByRole("button", { name: "Next", exact: true }).click();
  f.withdraw();
  await expect(f.list.locator(".location-rows li")).toHaveCount(10);
  await expect(first).toContainText("Isolated location 01");
  await expect(
    f.list.getByText("Isolated location 26", { exact: true }),
  ).toHaveCount(0);
  await expect(
    f.list.getByRole("navigation", { name: "Location pages" }),
  ).toHaveCount(0);
  expect(f.styles()).toBe(1);
});

test("stale snapshots cannot replace the live list and recover when caught up", async ({
  page,
}) => {
  const f = await fixture(page);
  f.stale(true);
  f.update();
  await expect(f.list.getByRole("alert")).toContainText(
    "Locations couldn’t load",
  );
  await expect(f.list.locator(".location-rows li")).toHaveCount(0);
  f.stale(false);
  await expect(f.list.locator(".location-rows li")).toHaveCount(25);
  await expect(f.list.locator(".row-reading").first()).toContainText("802");
  await expect(f.list.getByRole("alert")).toHaveCount(0);
  expect(f.styles()).toBe(1);
});

test("a failed list refresh has a working retry without another live event", async ({
  page,
}) => {
  const f = await fixture(page);
  f.unavailable(true);
  f.update();
  await expect(f.list.getByRole("alert")).toContainText(
    "Locations couldn’t load",
  );
  f.unavailable(false);
  await f.list.getByRole("button", { name: "Try again" }).click();
  await expect(f.list.locator(".location-rows li")).toHaveCount(25);
  await expect(f.list.locator(".row-reading").first()).toContainText("802");
  expect(f.styles()).toBe(1);
});

test("a failed metric switch shows retry instead of stale units or endless loading", async ({
  page,
}) => {
  const f = await fixture(page);
  f.unavailable(true);
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Show on map").selectOption("humidity");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(f.list.getByRole("alert")).toContainText(
    "Locations couldn’t load",
  );
  await expect(f.list.locator(".location-rows li")).toHaveCount(0);
  f.unavailable(false);
  await f.list.getByRole("button", { name: "Try again" }).click();
  await expect(f.list.locator(".row-reading").first()).toContainText("0");
  await expect(f.list.locator(".row-reading small").first()).toContainText(
    "% Humidity",
  );
  await expect(f.list.getByText("Updating locations…")).toHaveCount(0);
  expect(f.styles()).toBe(1);
});
