import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { test, expect, type Page } from "@playwright/test";

// Mobile MapHandoffService encrypts individual fields and sends epoch
// milliseconds in a compressed (unverified) history list. Use only test keys.
function appLink(t: number, chart: boolean) {
  const encrypt = (value: string) => {
    const iv = randomBytes(16);
    const cipher = createCipheriv(
      "aes-256-gcm",
      Buffer.from(process.env.ICAAN_TEST_APP_KEY!, "base64url"),
      iv,
    );
    return Buffer.concat([
      iv,
      cipher.update(value),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64url");
  };
  const records = Array.from({ length: 500 }, (_, i) => ({
    ts: t + (i - 499) * 60000,
    co2: 500 + i,
  }));
  const wall =
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Australia/Sydney",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .format(t - 60000)
      .replace(" ", "T") + ".123";
  return (
    "/#" +
    new URLSearchParams({
      kid: "isolated-app",
      deviceId: encrypt("Isolated BLE id"),
      co2: encrypt(chart ? "998" : "999"),
      records: gzipSync(JSON.stringify(records)).toString("base64url"),
      ...(chart ? { ts: encrypt(wall) } : {}),
    })
  );
}

export function airspotChecks(
  api: string | undefined,
  login: (page: Page) => Promise<void>,
) {
  test.describe("AirSpot device icon", () => {
    test.use({ timezoneId: "Australia/Sydney" });
    for (const chart of [true, false])
      test(
        chart ? "guest chart selection" : "signed-in latest sample",
        async ({ page, request }) => {
          if (!chart) await login(page);
          const t = Math.floor(Date.now() / 1000) * 1000 - 120000 + 123;
          const expected = t - (chart ? 60000 : 0);
          const ppm = chart ? 998 : 999;
          const name = "Isolated AirSpot " + randomUUID();
          const seed = await request.post(api + "/api/v1/submissions", {
            headers: { Authorization: "Bearer isolated-participant" },
            data: {
              id: randomUUID(),
              name,
              latitude: -37.8,
              longitude: 144.9,
              co2: 700,
              observedAt: new Date(t - 360000).toISOString(),
              address: "",
              instrument: "",
              notes: "",
            },
          });
          expect(seed.ok()).toBe(true);
          const venue = (await seed.json()).publishedVenueId;
          expect(venue).toBeTruthy();
          const point = {
            id: venue,
            name,
            latitude: -37.8,
            longitude: 144.9,
            co2: 700,
            observedAt: new Date(t - 360000).toISOString(),
            revision: 1,
          };
          await page.route("**/api/v1/search?*", (route) =>
            route.fulfill({
              json: { venues: [point], places: [], externalStatus: "disabled" },
            }),
          );
          const writes: string[] = [];
          page.on("request", (r) => {
            if (r.method() === "POST" && r.url().includes("/api/submissions"))
              writes.push(r.url());
          });
          const handoff = page.waitForResponse("**/api/handoff/ingest");
          await page.goto(appLink(t, chart));
          const verified = await handoff;
          expect(verified.status()).toBe(200);
          const { data } = await verified.json();
          expect(data).toMatchObject({
            co2: ppm,
            deviceId: "",
            records: [],
            instrument: "AirSpot",
          });
          expect(data).not.toHaveProperty("handoffToken");
          expect(Date.parse(data.timestamp)).toBe(expected);
          await expect(
            page.getByText("Tap where you took this reading", { exact: false }),
          ).toBeVisible();
          expect(new URL(page.url()).hash).toBe("");
          await expect(page.getByRole("dialog")).toHaveCount(0);
          await page.getByLabel("Find a place").fill("Isolated");
          await page.getByRole("option").filter({ hasText: name }).click();
          const dialog = page.getByRole("dialog");
          await expect(dialog.getByLabel("CO₂ reading")).toHaveValue(
            String(ppm),
          );
          await expect(dialog.getByLabel("Sensor used")).toHaveValue("AirSpot");
          await expect(dialog).not.toContainText("Verified device");
          expect(writes).toEqual([]);
          const saved = page.waitForResponse(
            chart ? "**/api/submissions/guest" : "**/api/submissions",
          );
          await dialog
            .getByRole("button", { name: "Submit reading", exact: true })
            .click();
          if (chart)
            await dialog
              .getByRole("button", { name: "Submit as guest" })
              .click();
          const response = await saved;
          expect(response.ok()).toBe(true);
          const body = response.request().postDataJSON();
          expect(body).toMatchObject({
            venueId: venue,
            latitude: -37.8,
            longitude: 144.9,
            co2: ppm,
            instrument: "AirSpot",
          });
          expect(Date.parse(body.observedAt)).toBe(expected);
          expect(body).not.toHaveProperty("deviceId");
          expect(body).not.toHaveProperty("records");
          expect(await response.json()).toMatchObject({
            status: "published",
            publishedVenueId: venue,
          });
          await expect(dialog).toContainText("published to the map");
          const location = await (
            await request.get(api + "/api/v1/venues/" + venue)
          ).json();
          expect(location.co2).toBe(ppm);
          expect(Date.parse(location.observedAt)).toBe(expected);
        },
      );
    test("unknown key and cancelled samples leave no reading", async ({
      page,
    }) => {
      const link = appLink(Date.now(), false);
      await page.goto(link.replace("isolated-app", "missing-key"));
      await expect(page.getByText(/link could not be verified/)).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.goto(link);
      await expect(page.getByText(/Tap where you took/)).toBeVisible();
      await page.locator(".contribute-action").click();
      await expect(page.locator(".contribute-action")).toHaveText(
        "Add reading",
      );
      await page.locator(".mapboxgl-canvas").click();
      await expect(page.getByLabel("CO₂ reading")).toHaveValue("");
    });
  });
}
