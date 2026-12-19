import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("download includes every filtered public result, not just the visible page", async ({
  page,
}) => {
  const points = Array.from({ length: 30 }, (_, index) => ({
    id: `fixture-${index}`,
    name: `Isolated export ${String(index).padStart(2, "0")}`,
    address: "Browser fixture only",
    latitude: 0,
    longitude: 0,
    co2: 700 + index,
    observedAt: "2026-11-04T01:02:03Z",
    revision: 1,
  }));
  let styleLoads = 0;
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) => {
    styleLoads++;
    return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
  });
  await page.route("**/api/v1/map/**", (route) => {
    if (route.request().url().includes("/tiles/"))
      return route.fulfill({
        contentType: "application/vnd.mapbox-vector-tile",
        body: Buffer.alloc(0),
      });
    const query = new URL(route.request().url()).searchParams;
    const min = Number(query.get("co2Min") ?? 0);
    return route.fulfill({
      json: {
        revision: 1,
        points: points.filter((p) => p.co2 >= min),
        truncated: false,
      },
    });
  });
  await page.routeWebSocket("**/api/v1/live?*", (socket) =>
    socket.send(
      JSON.stringify({
        type: "snapshot",
        revision: 1,
        resync: false,
        count: 30,
        points,
      }),
    ),
  );
  await page.goto("/");
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
  );
  await page
    .getByRole("button", { name: "List of locations", exact: true })
    .click();
  const list = page.getByRole("complementary", {
    name: "Locations in this area",
  });
  await expect(list.getByRole("status")).toHaveText("30 matching locations");
  await expect(list.locator(".location-rows > li")).toHaveCount(25);
  const scrollBody = list.locator(".location-detail-body");
  await scrollBody.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(
    list.getByRole("button", { name: "Next", exact: true }),
  ).toBeInViewport();
  await expect(
    list.getByRole("button", { name: "Close location list" }),
  ).toBeInViewport();
  await scrollBody.evaluate((node) => {
    node.scrollTop = 0;
  });
  async function download() {
    const waiting = page.waitForEvent("download");
    await list.getByRole("button", { name: "Download CSV" }).click();
    const file = await waiting;
    expect(file.suggestedFilename()).toMatch(
      /^icaan-locations-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const csv = await readFile((await file.path())!, "utf8");
    expect(csv).toContain('"CO2 (ppm)","Observed at (UTC)"');
    return csv;
  }
  const full = await download();
  expect(full.trimEnd().split("\r\n")).toHaveLength(31);
  expect(full).toContain('"fixture-29"');
  expect(full).toContain(',729,"2026-11-04T01:02:03Z"');
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Minimum", { exact: true }).fill("710");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(list.getByRole("status")).toHaveText("20 matching locations");
  expect((await download()).trimEnd().split("\r\n")).toHaveLength(21);
  await page.screenshot({
    path: `artifacts/location-export-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("Minimum", { exact: true }).fill("900");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(list.getByRole("status")).toHaveText("0 matching locations");
  await expect(list.getByRole("button", { name: "Download CSV" })).toHaveCount(
    0,
  );
  expect(styleLoads).toBe(1);
});
