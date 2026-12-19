import { test, expect } from "@playwright/test";

// Only local public read paths. Provider requests are intercepted, never sent.
test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\//, (route) => route.abort());
  await page.route("https://api.mapbox.com/styles/v1/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await page.route("**/api/v1/search?*", (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("external", "false");
    return route.continue({ url: url.toString() });
  });
});

test("a shared location opens its map details and keeps contribution in one dialog", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.copiedLocation = value;
        },
      },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.getByLabel("Find a place").fill("Konsum");
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  const panel = page.getByRole("complementary", { name: "Location details" });
  const name = await panel.locator("h2").innerText();
  const fullPage = await panel
    .getByRole("link", { name: "Open full location page" })
    .getAttribute("href");
  const id = fullPage!.split("/").pop()!;
  await panel.getByRole("button", { name: "Share location" }).click();
  await expect(panel.getByRole("status")).toHaveText("Link copied");
  const copied = await page
    .locator("html")
    .getAttribute("data-copied-location");
  expect(copied).toBe(`http://localhost:3000/map/${id}`);
  await page.goto(copied!);
  await expect(panel.locator("h2")).toHaveText(name);
  await expect(panel.locator(".detail-value strong")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveTitle(`${name} on the map · ICAAN`);
  await panel.getByRole("button", { name: "Add a reading here" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    page.getByRole("dialog").getByLabel("CO₂", { exact: false }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await page.goto(fullPage!);
  await expect(page.getByRole("link", { name: "View on map" })).toHaveAttribute(
    "href",
    `/map/${id}`,
  );
  await page.getByRole("button", { name: "Share location" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Link copied" }),
  ).toBeVisible();
});

test("cancelled sharing stays quiet and denied clipboard offers a selectable link", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: async () => {
        throw new DOMException("Cancelled", "AbortError");
      },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.getByLabel("Find a place").fill("Konsum");
  await page
    .getByRole("option", { name: /Konsum/ })
    .first()
    .click();
  const panel = page.getByRole("complementary", { name: "Location details" });
  const share = panel.getByRole("button", { name: "Share location" });
  await share.click();
  await expect(share).toBeEnabled();
  await expect(panel.getByRole("status")).toBeEmpty();
  await expect(page.getByLabel("Location link")).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "share", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
      configurable: true,
    });
  });
  await share.click();
  const input = page.getByLabel("Location link");
  await expect(input).toHaveValue(
    /^http:\/\/localhost:3000\/map\/[a-f0-9-]{36}$/,
  );
  await expect(input).toBeFocused();
  expect(
    await input.evaluate(
      (node: HTMLInputElement) => node.selectionEnd! - node.selectionStart!,
    ),
  ).toBe(await input.inputValue().then((value) => value.length));
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({
    width: test.info().project.name === "mobile" ? 390 : 1440,
    height: 900,
  });
  await input.scrollIntoViewIfNeeded();
  const fieldBounds = (await input.boundingBox())!;
  const panelBounds = (await panel.boundingBox())!;
  expect(fieldBounds.y + fieldBounds.height).toBeLessThanOrEqual(
    panelBounds.y + panelBounds.height,
  );
  await page.screenshot({
    path: `artifacts/location-sharing-${test.info().project.name}.png`,
  });
});

test("malformed and unavailable location links do not expose a map selection", async ({
  page,
}) => {
  for (const id of ["not-a-location", "00000000-0000-4000-8000-000000000000"]) {
    await page.goto(`/map/${id}`);
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Location details" }),
    ).toHaveCount(0);
  }
});
