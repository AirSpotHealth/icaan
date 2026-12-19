import { test, expect } from "@playwright/test";

const venues = [1, 2].map((n) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  name: `Isolated search fixture ${n}`,
  address: `${n} Test Street · browser fixture only`,
  latitude: -33.88,
  longitude: 151.2,
  co2: 750,
  observedAt: "2026-11-04T00:00:00Z",
  revision: 1,
}));
const place = {
  id: "external-fixture-id",
  name: "Isolated café fixture",
  address: "12 Test Street · browser fixture only",
  latitude: -33.89,
  longitude: 151.21,
  provider: "geoapify",
};
const result = (external: boolean) => ({
  venues,
  places: external ? [place] : [],
  externalStatus: external ? "ok" : "disabled",
  attribution: "Isolated browser fixture",
});

test.beforeEach(async ({ page }) => {
  await page.route(
    /https:\/\/([^/]+\.)?(mapbox\.com|mapbox\.cn|geoapify\.com)\//,
    (route) => route.abort(),
  );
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
  await page.route("**/api/v1/search?*", (route) =>
    route.fulfill({
      json: result(
        new URL(route.request().url()).searchParams.get("external") !== "false",
      ),
    }),
  );
  await page.route("**/api/v1/venues/*", (route) =>
    route.fulfill({
      json:
        venues.find((v) => route.request().url().endsWith(v.id)) ?? venues[0],
    }),
  );
});

test("keyboard search preserves map layout, dismisses cleanly and restores list focus", async ({
  page,
}) => {
  const searches: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/search?")) searches.push(r.url());
  });
  await page.goto("/");
  const input = page.getByRole("combobox", { name: "Find a place" });
  const initial = (await page.locator(".map-search").boundingBox())!;
  await page.clock.setFixedTime(new Date("2026-11-04T00:08:00Z"));
  await input.fill("Fixture");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(page.getByRole("option").first()).toContainText("8 min ago");
  await expect(page.getByRole("option").first()).toContainText("750 ppm");
  const opened = (await page.locator(".map-search").boundingBox())!;
  expect(opened.height).toBe(initial.height);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    const sheet = (await page.locator(".search-popup").boundingBox())!;
    expect(sheet.y).toBeGreaterThan(opened.y + opened.height);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(
      page.viewportSize()!.height,
    );
  }
  await input.press("ArrowDown");
  await expect(input).toHaveAttribute(
    "aria-activedescendant",
    "place-result-0",
  );
  await input.press("ArrowDown");
  await expect(page.getByRole("option").nth(1)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(input).toBeFocused();
  await page.screenshot({
    path: `artifacts/search-keyboard-${test.info().project.name}.png`,
    fullPage: true,
  });
  await input.press("Enter");
  await expect(
    page.getByRole("heading", { name: venues[1].name, exact: true }),
  ).toBeVisible();
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Close location details" }).click();
  await input.press("Escape");
  await expect(input).toHaveValue("Fixture");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input.press("ArrowDown");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("button", { name: /Search addresses/ }).focus();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input.press("ArrowDown");
  await page.getByRole("button", { name: "List of locations" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Close location list" })
    .press("Escape");
  await expect(
    page.getByRole("button", { name: "List of locations" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  expect(
    searches.every(
      (url) => new URL(url).searchParams.get("external") === "false",
    ),
  ).toBe(true);
  await expect(page.locator(".mapboxgl-map")).toHaveCount(1);
});

test("only explicit wider search returns ordinary places and carries their address into one dialog", async ({
  page,
}) => {
  const searches: boolean[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/search?"))
      searches.push(new URL(r.url()).searchParams.get("external") !== "false");
  });
  let submitted: Record<string, unknown> = {};
  await page.route("**/api/submissions", (route) => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 401, json: { error: "Sign in required" } });
  });
  await page.goto("/");
  await page.getByRole("combobox").fill("Fixture");
  await expect(page.getByRole("option")).toHaveCount(2);
  expect(searches).toEqual([false]);
  await page.getByRole("button", { name: /Search addresses/ }).click();
  const ordinary = page.getByRole("option", { name: /Isolated café fixture/ });
  await expect(ordinary).toContainText("Place · no readings yet");
  await expect(ordinary).toContainText(place.address);
  expect(searches).toEqual([false, true]);
  if (test.info().project.name === "mobile") await ordinary.tap();
  else await ordinary.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText(place.address);
  await dialog.getByLabel("CO₂", { exact: false }).fill("810");
  await dialog.getByRole("button", { name: "Submit reading" }).click();
  await expect(
    dialog.getByRole("button", { name: "Submit as guest" }),
  ).toBeFocused();
  expect(submitted).toMatchObject({
    name: place.name,
    address: place.address,
    latitude: place.latitude,
    longitude: place.longitude,
    co2: 810,
  });
  expect(submitted).not.toHaveProperty("venueId");
});

test("a delayed old result cannot replace a new query or survive clearing", async ({
  page,
}) => {
  let release!: () => void,
    finished = false,
    started = false;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/search?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("q") === "Slow") {
      started = true;
      await delayed;
      await route
        .fulfill({
          json: {
            ...result(false),
            venues: [{ ...venues[0], name: "Old response fixture" }],
          },
        })
        .catch(() => {});
      finished = true;
    } else await route.fulfill({ json: result(false) });
  });
  await page.goto("/");
  const input = page.getByRole("combobox");
  await input.fill("Slow");
  await expect.poll(() => started).toBe(true);
  await input.fill("Fixture");
  await expect(page.getByRole("option").first()).toContainText(venues[0].name);
  release();
  await expect.poll(() => finished).toBe(true);
  await expect(
    page.getByRole("option", { name: /Old response fixture/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("option")).toHaveCount(0);
});
