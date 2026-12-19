import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("measurement selection stays consistent across map, list, export and sharing without reloading the basemap", async ({
  page,
}) => {
  let styles = 0;
  const requests: URL[] = [];
  const sockets: URL[] = [];
  const point = {
    id: "00000000-0000-4000-8000-000000000018",
    name: "Isolated measurement fixture",
    address: "Browser fixture only",
    latitude: -33.88,
    longitude: 151.2,
    co2: 820,
    observedAt: "2026-11-04T00:00:00Z",
    revision: 1,
  };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    styles++;
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.route("**/api/v1/map/**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.pathname.includes("/tiles/")) return route.fulfill({ status: 204 });
    const metric = url.searchParams.get("metric");
    const points =
      metric === "pm25"
        ? []
        : [
            {
              ...point,
              ...(metric ? { value: metric === "temperature" ? -3.5 : 0 } : {}),
            },
          ];
    return route.fulfill({ json: { revision: 1, points, truncated: false } });
  });
  await page.routeWebSocket("**/api/v1/live?*", (socket) => {
    const url = new URL(socket.url());
    sockets.push(url);
    socket.send(
      JSON.stringify({
        type: "snapshot",
        revision: 1,
        resync: true,
        count: url.searchParams.get("metric") === "pm25" ? 0 : 1,
        points: [],
      }),
    );
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.sharedMetric = value;
        },
      },
    });
  });
  await page.goto("/?view=1&lng=151.2&lat=-33.88&zoom=15");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  for (const [metric, value, unit] of [
    ["temperature", "-3.5", "°C"],
    ["humidity", "0", "%"],
    ["pm25", "", "µg/m³"],
  ]) {
    await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByLabel("Show on map").selectOption(metric);
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect
      .poll(() => sockets.at(-1)?.searchParams.get("metric"))
      .toBe(metric);
    await expect
      .poll(() =>
        requests.some(
          (u) =>
            u.pathname.includes("/tiles/") &&
            u.searchParams.get("metric") === metric,
        ),
      )
      .toBe(true);
    await page.getByRole("button", { name: "List of locations" }).click();
    const list = page.getByRole("complementary", {
      name: "Locations in this area",
    });
    await expect(list.getByRole("status").first()).toHaveText(
      metric === "pm25" ? "0 matching locations" : "1 matching locations",
    );
    if (metric !== "pm25") {
      await expect(list.locator(".row-reading")).toContainText(value);
      await expect(list.locator(".row-reading small")).toContainText(unit);
      const download = page.waitForEvent("download");
      await list.getByRole("button", { name: "Download CSV" }).click();
      const csv = await readFile((await (await download).path())!, "utf8");
      expect(csv).toContain(`(${unit})`);
      expect(csv).toContain(`,151.2,${value},`);
    }
    await list.getByRole("button", { name: "Share view" }).click();
    const shared = await page
      .locator("html")
      .getAttribute("data-shared-metric");
    expect(new URL(shared!).searchParams.get("metric")).toBe(metric);
    await list.getByRole("button", { name: "Close location list" }).click();
  }
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Show on map").selectOption("temperature");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Filters/ }).click();
  await expect(page.getByLabel("Show on map")).toHaveValue("pm25");
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect
    .poll(() => sockets.at(-1)?.searchParams.get("metric"))
    .toBe(null);
  await expect(page.getByLabel("Show on map")).toHaveValue("co2");
  await page.screenshot({
    path: `artifacts/map-measurement-controls-${test.info().project.name}.png`,
  });
  expect(styles).toBe(1);
  expect(errors).toEqual([]);
});
