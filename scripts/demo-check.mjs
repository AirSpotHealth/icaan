import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const api = "http://127.0.0.1:3381",
  web = "http://127.0.0.1:3380";
const browser = await chromium.launch({
  args: ["--proxy-server=http://127.0.0.1:1"],
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(12000);
  await page.route("**/*", (r) =>
    [api, web].includes(new URL(r.request().url()).origin)
      ? r.continue()
      : r.abort(),
  );
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(web);
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
    { timeout: 15000 },
  );
  await click("Owner");
  await page.getByLabel("Organization name").fill("Practice network");
  await click("Submit organization application");
  await expect(page.getByText(/Pending reviewer approval/)).toBeVisible();
  await click("Reviewer");
  await page.getByRole("button", { name: "Applications", exact: true }).click();
  await page
    .locator("article")
    .filter({ hasText: "Practice network" })
    .getByText("Approve organization")
    .click();
  await expect(
    page.locator("article").filter({ hasText: "Practice network" }),
  ).toHaveCount(0);
  await click("Owner");
  await page
    .getByRole("button", { name: "Manage", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "API keys", exact: true }).click();
  await page.getByText("Create API key", { exact: true }).click();
  await click("Generate API key");
  const codes = page.getByRole("status").locator("code");
  const id = await codes.nth(0).innerText();
  const token = await codes.nth(1).innerText();
  await click("I have saved this key");
  await click("Assign venue");
  await page.getByLabel("Venue name").fill("Practice room");
  await page.getByLabel("Latitude").fill("-33.881");
  await page.getByLabel("Longitude").fill("151.202");
  await click("Save venue");
  await expect(page.getByText(/Practice room · Owner review/)).toBeVisible();
  const [{ devices }] = await (
    await page.request.get(web + "/api/organizations")
  ).json();
  const venue = devices[0].venueId;
  assert.equal(devices[0].id, id);
  const result = JSON.parse(
    execFileSync("python3", ["examples/airgradient.py", api, "--send"], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: resolve("."),
        ICAAN_DEVICE_ID: id,
        ICAAN_DEVICE_TOKEN: token,
        ICAAN_API_URL: api,
      },
    }),
  );
  assert.equal(result.accepted, 1);
  assert.equal(
    (await page.request.get(api + "/api/v1/venues/" + venue)).status(),
    404,
  );
  await click("Manage sensor");
  await expect(page.getByText("713 ppm")).toBeVisible();
  await click("Publish reading");
  await expect(page.getByText("Published at Practice room.")).toBeVisible();
  await page.getByRole("link", { name: "View on map", exact: true }).click();
  await expect(page).toHaveURL(web + "/map/" + venue);
  await expect(page.locator(".detail-value strong")).toHaveText("713");
  await page.locator(".detail-history summary").click();
  await expect(page.locator(".history-summary")).toContainText(
    "1 sample across",
  );
  await expect(page.locator(".map-stage")).toHaveAttribute(
    "data-connection",
    "Live · connected",
    { timeout: 15000 },
  );
  const csv = execFileSync(
    "python3",
    ["examples/viewport_csv.py", "--origin", api],
    { encoding: "utf8" },
  );
  assert(csv.includes(venue) && csv.includes(",713") && csv.includes(",625"));
  console.log(
    "Verified local map, owner, reviewer, issued key, simulated AirGradient upload, publication, chart and CSV.",
  );
} finally {
  await browser.close();
}
