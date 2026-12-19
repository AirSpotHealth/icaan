import { test, expect, type Page } from "@playwright/test";

declare global {
  interface Window {
    fixtureGeoCalls: number;
  }
}

const view =
  "/?view=1&lng=151.20931&lat=-33.86882&zoom=13.25&bearing=-35&pitch=24&co2Min=0&co2Max=1200&since=2026-11-01T00%3A00%3A00.000Z&until=2026-11-05T00%3A00%3A00.000Z";
const liveRequests = new WeakMap<Page, URL[]>();
const listName = { name: "Locations in this area" };

test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await page.route("**/api/v1/map/**", (route) =>
    route.request().url().includes("/tiles/")
      ? route.fulfill({
          contentType: "application/vnd.mapbox-vector-tile",
          body: Buffer.alloc(0),
        })
      : route.fulfill({ json: { revision: 1, truncated: false, points: [] } }),
  );
  const sockets: URL[] = [];
  liveRequests.set(page, sockets);
  await page.routeWebSocket("**/api/v1/live?*", (socket) => {
    sockets.push(new URL(socket.url()));
    socket.send(
      JSON.stringify({
        type: "snapshot",
        revision: 1,
        resync: false,
        count: 0,
        points: [],
      }),
    );
  });
  await page.addInitScript(() => {
    window.fixtureGeoCalls = 0;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) => {
          window.fixtureGeoCalls++;
          success({
            coords: { latitude: -17.7, longitude: 179.999 },
          } as GeolocationPosition);
        },
      },
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.copiedView = value;
        },
      },
    });
  });
});

test("shared view restores filters and camera before loading; sharing and editing retain one map", async ({
  page,
}) => {
  const snapshots: URL[] = [];
  const tiles: URL[] = [];
  const sockets = liveRequests.get(page)!;
  let styles = 0;
  page.on("request", (request) => {
    if (request.url().includes("/styles/v1/")) styles++;
    if (request.url().includes("/map/snapshot?"))
      snapshots.push(new URL(request.url()));
    if (request.url().includes("/map/tiles/"))
      tiles.push(new URL(request.url()));
  });
  await page.goto(`${view}&token=isolated-not-forwarded`);
  await expect(
    page.getByRole("button", { name: "Filters · On", exact: true }),
  ).toBeVisible();
  await expect.poll(() => snapshots.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.fixtureGeoCalls)).toBe(0);
  for (const request of snapshots) {
    expect(Number(request.searchParams.get("west"))).toBeLessThan(151.21);
    expect(Number(request.searchParams.get("east"))).toBeGreaterThan(151.2);
    expect(Number(request.searchParams.get("south"))).toBeLessThan(-33.86);
    expect(Number(request.searchParams.get("north"))).toBeGreaterThan(-33.88);
  }
  await expect.poll(() => tiles.length).toBeGreaterThan(0);
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  for (const request of [...snapshots, ...tiles, ...sockets]) {
    expect(request.searchParams.get("co2Min")).toBe("0");
    expect(request.searchParams.get("co2Max")).toBe("1200");
    expect(request.searchParams.get("since")).toBe("2026-11-01T00:00:00.000Z");
    expect(request.searchParams.get("until")).toBe("2026-11-05T00:00:00.000Z");
    expect(request.searchParams.has("token")).toBe(false);
  }
  await page.getByRole("button", { name: "Filters · On", exact: true }).click();
  await expect(page.getByLabel("Minimum", { exact: true })).toHaveValue("0");
  await expect(page.getByLabel("Maximum", { exact: true })).toHaveValue("1200");
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(
    "2026-11-01",
  );
  await expect(page.getByLabel("To", { exact: true })).toHaveValue(
    "2026-11-04",
  );
  await page.getByLabel("Minimum", { exact: true }).fill("800");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  const list = page.getByRole("complementary", listName);
  await list.getByRole("button", { name: "Share view", exact: true }).click();
  await expect(list.getByText("Link copied", { exact: true })).toBeVisible();
  const copied = (await page.locator("html").getAttribute("data-copied-view"))!;
  const query = new URL(copied).searchParams;
  expect(query.get("co2Min")).toBe("0");
  expect(query.get("lng")).toBe("151.20931");
  expect(query.get("lat")).toBe("-33.86882");
  expect(query.get("zoom")).toBe("13.25");
  expect(query.get("bearing")).toBe("-35");
  expect(query.get("pitch")).toBe("24");
  expect(query.has("token")).toBe(false);
  // The mobile bottom sheet deliberately covers the lower map controls.
  await list.getByRole("button", { name: "Close location list" }).click();
  const movedRequest = page.waitForRequest((request) =>
    request.url().includes("/map/snapshot?"),
  );
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await movedRequest;
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  await expect(list.getByText("Link copied", { exact: true })).toHaveCount(0);
  await list.getByRole("button", { name: "Share view", exact: true }).click();
  const moved = (await page.locator("html").getAttribute("data-copied-view"))!;
  expect(Number(new URL(moved).searchParams.get("zoom"))).toBeGreaterThan(
    13.25,
  );
  expect(styles).toBe(1);
  await page.goto(moved);
  // Controls hydrate before the dynamically loaded map; wait for its initial
  // connection before asserting the second navigation's style request count.
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  await list.getByRole("button", { name: "Share view", exact: true }).click();
  expect(await page.locator("html").getAttribute("data-copied-view")).toBe(
    moved,
  );
  expect(await page.evaluate(() => window.fixtureGeoCalls)).toBe(0);
  expect(styles).toBe(2); // Exactly one per full navigation, none for actions.
});

test("shared camera permits manual location and represents an antimeridian viewport", async ({
  page,
}) => {
  const snapshots: URL[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/map/snapshot?"))
      snapshots.push(new URL(request.url()));
  });
  await page.goto(view);
  await expect.poll(() => snapshots.length).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Locate me", exact: true }).click();
  expect(await page.evaluate(() => window.fixtureGeoCalls)).toBe(1);
  await expect
    .poll(() => {
      const q = snapshots.at(-1)?.searchParams;
      return q && Number(q.get("west")) > Number(q.get("east"));
    })
    .toBe(true);
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  await page.getByRole("button", { name: "Share view", exact: true }).click();
  const q = new URL(
    (await page.locator("html").getAttribute("data-copied-view"))!,
  ).searchParams;
  expect(Number(q.get("lng"))).toBeCloseTo(179.999, 4);
  expect(Number(q.get("lat"))).toBeCloseTo(-17.7, 4);
});

test("denied clipboard exposes a selected link, and changed filters clear stale share feedback", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw Error("Isolated denied clipboard");
        },
      },
    });
  });
  await page.goto(view);
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  const list = page.getByRole("complementary", listName);
  await list.getByRole("button", { name: "Share view", exact: true }).click();
  const link = list.getByLabel("Map view link");
  await expect(link).toBeFocused();
  expect(
    await link.evaluate(
      (node: HTMLInputElement) => node.selectionEnd! - node.selectionStart!,
    ),
  ).toBe((await link.inputValue()).length);
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await list.getByRole("button", { name: "Share view", exact: true }).click();
    const inputBounds = (await link.boundingBox())!;
    const listBounds = (await list.boundingBox())!;
    expect(inputBounds.x + inputBounds.width).toBeLessThanOrEqual(
      listBounds.x + listBounds.width,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await page.screenshot({
    path: `artifacts/map-view-share-${test.info().project.name}.png`,
    scale: "css",
  });
  await page.getByRole("button", { name: "Filters · On", exact: true }).click();
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(link).toHaveCount(0);
  await list.getByRole("button", { name: "Share view", exact: true }).click();
  const query = new URL(await link.inputValue()).searchParams;
  for (const key of ["co2Min", "co2Max", "since", "until"])
    expect(query.has(key)).toBe(false);
});

test("invalid view settings explain the fallback and never reach public data requests", async ({
  page,
}) => {
  const requests: URL[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/map/snapshot?"))
      requests.push(new URL(request.url()));
  });
  await page.goto("/?view=1&lng=bad&lat=0&zoom=12&co2Min=-1");
  await expect(
    page.getByText(
      "This map link has invalid settings. Showing the default view.",
    ),
  ).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  expect(requests.every((url) => !url.searchParams.has("co2Min"))).toBe(true);
  await expect(
    page.getByRole("button", { name: "Filters", exact: true }),
  ).toBeVisible();
});

test("panning at the same live revision reuses visible sensor tiles", async ({
  page,
}) => {
  const tileRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/map/tiles/") &&
      new URL(request.url()).searchParams.get("revision") === "1"
    )
      tileRequests.push(request.url());
  });
  await page.goto(view);
  await expect.poll(() => tileRequests.length).toBeGreaterThan(0);
  await page.waitForLoadState("networkidle");
  const visible = new Set(tileRequests);
  tileRequests.length = 0;
  const sockets = liveRequests.get(page)!;
  const connections = sockets.length;
  await page.locator(".mapboxgl-canvas").press("ArrowRight");
  await expect.poll(() => sockets.length).toBeGreaterThan(connections);
  await page.waitForLoadState("networkidle");
  expect(tileRequests.filter((url) => visible.has(url))).toEqual([]);
});
