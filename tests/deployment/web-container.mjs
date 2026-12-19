// Smoke the real container stack. Read-only API paths, no cloud identity or map calls.
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
const base = process.env.ICAAN_CONTAINER_URL;
assert(base, "Set ICAAN_CONTAINER_URL to the isolated loopback web container");
const target = new URL(base);
assert(["localhost", "127.0.0.1"].includes(target.hostname));
assert.equal(target.protocol, "http:");
const checks = [];
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    let styleLoads = 0;
    const errors = [];
    await context.route(/https:\/\//, (route) => route.abort());
    await context.route("https://api.mapbox.com/styles/v1/**", (route) => {
      styleLoads++;
      return route.fulfill({ json: { version: 8, sources: {}, layers: [] } });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const root = await page.goto(base);
    assert.equal(root.status(), 200);
    assert.equal(root.headers()["x-frame-options"], "DENY");
    await page.locator(".mapboxgl-map").waitFor();
    await page.getByRole("button", { name: "List of locations" }).click();
    const list = page.getByRole("complementary", {
      name: "Locations in this area",
    });
    await list.waitFor();
    await page.getByText("0 matching locations", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Close location list" }).click();
    assert.equal(await page.locator(".mapboxgl-map").count(), 1);
    assert.equal(styleLoads, 1);
    checks.push(`${width}px empty public snapshot and preserved map`);
    await page.goto(
      `${base}/contribute?lat=0&lng=0&name=Isolated%20container%20fixture`,
    );
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.count(), 1);
    await dialog.getByLabel("CO₂", { exact: false }).fill("780");
    assert(
      await dialog
        .getByRole("button", { name: "Submit reading" })
        .isVisible(),
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    checks.push(`${width}px one-dialog contribution and responsive layout`);
    await page.goto(`${base}/account`);
    await page.getByRole("heading", { name: "Sign in to ICAAN" }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Sign in", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Continue with Google" })
        .isDisabled(),
      true,
    );
    assert(await page.getByText(/Account access is not connected/).isVisible());
    checks.push(`${width}px honest unconfigured identity screen`);
    assert.deepEqual(errors, []);
    checks.push(`${width}px no browser exceptions`);
    await context.close();
  }
  await mkdir("artifacts", { recursive: true });
  const report = {
    passed: true,
    baseURL: base,
    checks,
    providerTraffic:
      "HTTPS blocked; Mapbox style served by a labelled local fixture",
    limitations: [
      "No real basemap, identity provider or account publication exercised",
      "Browser runs on the same host as Docker",
    ],
  };
  await writeFile(
    "artifacts/web-container-browser.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
}
