import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const allowProviders = process.env.ALLOW_PROVIDER_TESTS === "1";
const hasMapKey =
  !!process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN ||
  /^NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=.+$/m.test(readFileSync(".env", "utf8"));
// Default CI/local checks must not consume provider allowances.
test.beforeEach(async ({ page }) => {
  if (allowProviders) return;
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
test("real published venue search and historical page work", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /ICAAN air-quality map/ }),
  ).toBeVisible();
  await page.getByLabel("Find a place").fill("Konsum");
  await expect(
    page.getByRole("option", { name: /Konsum/ }).first(),
  ).toBeVisible();
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  await page.getByRole("link", { name: /Open full location page/ }).click();
  await expect(page.getByText("Latest CO₂ reading")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "CO₂ history" }),
  ).toBeVisible();
  await expect(page.locator(".history svg circle").first()).toBeVisible();
  await expect(page.getByText(/Gaps mean no readings/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Add a reading here", exact: true }),
  ).toHaveAttribute("href", /\/contribute\?.*venue=/);
  await page.screenshot({
    path: `artifacts/venue-history-${test.info().project.name}.png`,
    fullPage: true,
  });
  const venueURL = page.url();
  const providerRequests: string[] = [];
  page.on("request", (request) => {
    if (/mapbox\.(com|cn)|geoapify\.com/.test(request.url()))
      providerRequests.push(request.url());
  });
  let submitted: { venueId?: string; co2?: number } = {};
  await page.route("**/api/submissions", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 401, json: { error: "Sign in required" } });
  });
  const addReading = page.getByRole("link", {
    name: "Add a reading here",
    exact: true,
  });
  await addReading.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText("Konsum");
  await dialog.getByLabel("CO₂", { exact: false }).fill("790");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByRole("button", { name: "Submit as guest" }),
  ).toBeFocused();
  expect(submitted).toMatchObject({
    venueId: venueURL.split("/").pop(),
    co2: 790,
  });
  expect(page.url()).toBe(venueURL);
  await expect(page.locator(".mapboxgl-map")).toHaveCount(0);
  expect(providerRequests).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(addReading).toBeFocused();
  if (test.info().project.name === "mobile") {
    await page.setViewportSize({ width: 320, height: 568 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    await addReading.click();
    await expect(dialog.getByLabel("CO₂", { exact: false })).toBeFocused();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await page.keyboard.press("Escape");
  }
  expect(errors).toEqual([]);
});
test("missing Mapbox configuration is explicit", async ({ page }) => {
  test.skip(hasMapKey, "Configured provider is tested separately");
  await page.goto("/");
  await expect(
    page.getByText(/Map preview requires a restricted Mapbox/),
  ).toBeVisible();
  await page.screenshot({
    path: `artifacts/configuration-${test.info().project.name}.png`,
    fullPage: true,
  });
});
test("Mapbox renders with live data", async ({ page }) => {
  test.skip(
    !hasMapKey || !allowProviders,
    "Requires preview Mapbox token; no mock basemap performance claim",
  );
  await page.goto("/");
  await expect(page.locator(".mapboxgl-canvas")).toBeVisible();
  const container = page.locator(".map-canvas");
  await expect(container).toBeInViewport();
  expect((await container.boundingBox())!.height).toBeGreaterThan(300);
  await expect(page.locator(".map-note")).toHaveCount(0);
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
    {
      timeout: 15000,
    },
  );
  await page.waitForFunction(
    () => performance.getEntriesByName("icaan:map-ready").length > 0,
  );
  await page.screenshot({
    path: `artifacts/map-${test.info().project.name}.png`,
    fullPage: true,
  });
});
test("invalid venue URL returns 404", async ({ page }) => {
  expect((await page.goto("/venues/not-an-id"))?.status()).toBe(404);
});

// These checks exercise the real interface without requesting a provider basemap.
test("search is internal by default and layout fits narrow screens", async ({
  page,
}) => {
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/search?")) searches.push(request.url());
  });
  await page.goto("/");
  await page.getByLabel("Find a place").fill("Konsum");
  await expect(
    page.getByRole("option", { name: /Konsum/ }).first(),
  ).toBeVisible();
  expect(searches.length).toBeGreaterThan(0);
  expect(
    searches.every(
      (url) => new URL(url).searchParams.get("external") === "false",
    ),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: /Search addresses/ }),
  ).toBeVisible();
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({
    width: test.info().project.name === "mobile" ? 390 : 1440,
    height: 900,
  });
  await page.locator(".map-key summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/conditions/)).toBeVisible();
  await page.screenshot({
    path: `artifacts/ui-${test.info().project.name}.png`,
    fullPage: true,
  });
});

// A deliberately empty local style tests click/pin behaviour without fetching
// provider tiles. This is interaction evidence, never a basemap benchmark.
test("click a map location and carry its pin into Add a reading", async ({
  page,
}) => {
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [
          {
            id: "local-test-background",
            type: "background",
            paint: { "background-color": "#e7ece5" },
          },
        ],
      }),
    }),
  );
  await page.goto("/");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
    {
      timeout: 15000,
    },
  );
  await expect(page.getByText("Live · connected", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.locator(".map-rail")).toHaveCount(0);
  const canvas = page.locator(".mapboxgl-canvas");
  const canvasBox = (await canvas.boundingBox())!;
  // Use unobstructed map space; the search panel floats over the upper left.
  await canvas.click({
    position: { x: canvasBox.width / 2, y: canvasBox.height / 2 },
  });
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Add reading", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Submit reading" }),
  ).toBeVisible();
  await page.getByLabel("CO₂", { exact: false }).fill("720");
  expect(new URL(page.url()).pathname).toBe("/");
  await page.screenshot({
    path: `artifacts/map-dialog-${test.info().project.name}.png`,
    fullPage: true,
  });
});

// Synthetic browser coordinates are isolated test inputs, never actual user GPS.
test("auto-location centres nearby without provider requests", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({
            coords: { latitude: -33.88, longitude: 151.2 },
          } as GeolocationPosition),
      },
    });
  });
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [
          {
            id: "local-test-background",
            type: "background",
            paint: { "background-color": "#e7ece5" },
          },
        ],
      }),
    }),
  );
  const nearby = page.waitForRequest((request) => {
    const u = new URL(request.url());
    return (
      u.pathname === "/api/v1/map/snapshot" &&
      Number(u.searchParams.get("west")) > 150 &&
      Number(u.searchParams.get("east")) < 152
    );
  });
  await page.goto("/");
  await nearby;
  await expect(
    page.getByRole("button", { name: "Locate me", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".location-notice")).toHaveCount(0);
});

// Filter changes must update our sources, not recreate the basemap.
test("filters update snapshot, tile and live requests without reloading Mapbox", async ({
  page,
}) => {
  let styles = 0;
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    styles++;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [
          {
            id: "local-test-background",
            type: "background",
            paint: { "background-color": "#e7ece5" },
          },
        ],
      }),
    });
  });
  await page.goto("/");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  const baseline = styles;
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("Minimum", { exact: true }).fill("800");
  await page.getByLabel("Maximum", { exact: true }).fill("1000");
  const snapshot = page.waitForRequest(
    (r) => r.url().includes("/map/snapshot?") && r.url().includes("co2Min=800"),
  );
  const tile = page.waitForRequest(
    (r) => r.url().includes("/map/tiles/") && r.url().includes("co2Min=800"),
  );
  const socket = page.waitForEvent("websocket", {
    predicate: (ws) => ws.url().includes("co2Min=800"),
  });
  await page.getByRole("button", { name: "Apply filters" }).click();
  await Promise.all([snapshot, tile, socket]);
  await expect(page.locator(".filter-count")).toContainText("locations");
  expect(styles).toBe(baseline);
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page.locator(".filter-toggle")).not.toContainText("On");
});

test("measured location details lead to one reading dialog", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Find a place").fill("Konsum");
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  await expect(
    page.getByRole("complementary", { name: "Location details" }),
  ).toBeVisible();
  await expect(page.locator(".detail-label")).toHaveText("Latest CO₂ reading");
  await expect(page.locator(".detail-value span")).toHaveText("ppm");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByText("View recent history", { exact: true }).click();
  await expect(page.locator(".location-details .history svg")).toBeVisible();
  await page.screenshot({
    path: `artifacts/location-details-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Add a reading here" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("location list uses map filters and opens details without another map", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "List of locations" }).click();
  const list = page.getByRole("complementary", {
    name: "Locations in this area",
  });
  await expect(list.locator(".location-rows button").first()).toBeVisible();
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
  await page.screenshot({
    path: `artifacts/location-list-${test.info().project.name}.png`,
    fullPage: true,
  });
  await list.locator(".location-rows button").first().click();
  await expect(
    page.getByRole("complementary", { name: "Location details" }),
  ).toBeVisible();
  await expect(list).toHaveCount(0);
  await page.getByRole("button", { name: "List of locations" }).click();
  await page.locator(".filter-toggle").click();
  await page.getByLabel("Minimum", { exact: true }).fill("99999");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(list).toContainText("No readings match here");
});

test("map panels align, filters cancel cleanly and closing details restores focus", async ({
  page,
}) => {
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [
          {
            id: "isolated-ui-background",
            type: "background",
            paint: { "background-color": "#edf2f5" },
          },
        ],
      },
    }),
  );
  await page.goto("/");
  const search = page.getByLabel("Find a place");
  const icon = page.locator(".search-icon");
  await expect(icon).toBeVisible();
  const fieldBox = (await search.boundingBox())!,
    iconBox = (await icon.boundingBox())!;
  expect(
    Math.abs(fieldBox.y + fieldBox.height / 2 - iconBox.y - iconBox.height / 2),
  ).toBeLessThan(2);
  expect(iconBox.x + iconBox.width).toBeLessThanOrEqual(fieldBox.x);
  await page.getByRole("button", { name: /Filters/ }).click();
  await expect(
    page.getByRole("heading", { name: "Filter readings" }),
  ).toBeFocused();
  await page.getByLabel("Minimum", { exact: true }).fill("700");
  await page.keyboard.press("Escape");
  await expect(page.locator("#map-filters")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Filters/ })).toBeFocused();
  await page.getByRole("button", { name: /Filters/ }).click();
  await expect(page.getByLabel("Minimum", { exact: true })).toHaveValue("");
  await page.screenshot({
    path: `artifacts/filters-${test.info().project.name}.png`,
  });
  const originalViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 480 });
  await page.getByLabel("To", { exact: true }).focus();
  const applyButton = page.getByRole("button", { name: "Apply filters" });
  await expect(applyButton).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Close filters" }),
  ).toBeInViewport();
  const applyBox = (await applyButton.boundingBox())!;
  expect(applyBox.height).toBeGreaterThanOrEqual(44);
  expect(applyBox.y + applyBox.height).toBeLessThanOrEqual(480);
  await page.screenshot({
    path: `artifacts/filter-short-${test.info().project.name}.png`,
  });
  await page.setViewportSize(originalViewport);
  await page.getByRole("button", { name: "Close filters" }).click();
  await search.fill("Konsum");
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  const panel = page.getByRole("complementary", { name: "Location details" });
  await expect(
    panel.getByRole("heading", { name: "Konsum", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".contribute-action")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Close location details" }),
  ).toBeFocused();
  const searchBox = (await page.locator(".map-search").boundingBox())!,
    panelBox = (await panel.boundingBox())!;
  if (page.viewportSize()!.width >= 768) {
    expect(Math.abs(searchBox.x - panelBox.x)).toBeLessThan(2);
    expect(panelBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
  } else {
    expect(panelBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  }
  // Wait for the defined 500ms camera transition before checking visibility.
  await page.waitForTimeout(600);
  const pinBox = (await page.locator(".mapboxgl-marker").boundingBox())!;
  if (page.viewportSize()!.width >= 768)
    expect(pinBox.x).toBeGreaterThan(panelBox.x + panelBox.width);
  else {
    expect(pinBox.y + pinBox.height).toBeLessThanOrEqual(panelBox.y);
    expect(pinBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
  }
  await page.screenshot({
    path: `artifacts/map-panel-${test.info().project.name}.png`,
    fullPage: true,
  });
  await panel.getByText("View recent history", { exact: true }).click();
  await expect(panel.locator(".history")).toBeVisible();
  if (test.info().project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(650);
  const expandedPanel = (await panel.boundingBox())!,
    expandedSearch = (await page.locator(".map-search").boundingBox())!,
    movedPin = (await page.locator(".mapboxgl-marker").boundingBox())!;
  if (page.viewportSize()!.width < 768) {
    expect(movedPin.y + movedPin.height).toBeLessThanOrEqual(expandedPanel.y);
    expect(movedPin.y).toBeGreaterThanOrEqual(
      expandedSearch.y + expandedSearch.height,
    );
  } else
    expect(movedPin.x).toBeGreaterThan(expandedPanel.x + expandedPanel.width);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(search).toBeFocused();
  await expect(page.locator(".contribute-action")).toBeVisible();
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
});

test("floating map controls fit each viewport and searching dismisses unfinished filters", async ({
  page,
}) => {
  let styleLoads = 0;
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    styleLoads++;
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.goto("/");
  await expect(page.locator(".mapboxgl-canvas")).toBeVisible();
  for (const width of [1440, 1024, 768, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
    const stage = (await page.locator(".map-stage").boundingBox())!;
    expect(stage.y).toBe(0);
    expect(stage.height).toBe(page.viewportSize()!.height);
    const search = (await page.locator(".map-search").boundingBox())!;
    const brand = (await page
      .getByRole("link", { name: "ICAAN home" })
      .boundingBox())!;
    expect(
      search.y >= brand.y + brand.height || search.x >= brand.x + brand.width,
    ).toBe(true);
    for (const locator of [
      page.getByRole("button", { name: "Filters", exact: true }),
      page.getByRole("button", { name: "List of locations" }),
      page.getByRole("button", { name: "Add reading", exact: true }),
      page.getByRole("link", { name: "Account", exact: true }),
    ]) {
      const box = (await locator.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await locator.click({ trial: true });
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.screenshot({ path: `artifacts/map-composition-${width}.png` });
  }
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Minimum", { exact: true }).fill("650");
  await page.getByLabel("Find a place").click();
  await expect(page.locator("#map-filters")).toHaveCount(0);
  await expect(page.getByLabel("Find a place")).toBeFocused();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByLabel("Minimum", { exact: true })).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Filters", exact: true }),
  ).toBeFocused();
  expect(styleLoads).toBe(1);
});
