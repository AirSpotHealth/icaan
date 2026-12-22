import { test, expect } from "@playwright/test";

test("all headers use the map wordmark at every breakpoint", async ({
  page,
  context,
}) => {
  await context.route("https://**/*", (r) => r.abort());
  const logo = page.getByRole("link", { name: "ICAAN home", exact: true });
  async function measure() {
    return logo.evaluate((element) =>
      [element, ...element.children].map((node) => {
        const css = getComputedStyle(node);
        return [
          node.tagName,
          node.textContent,
          css.display,
          css.fontFamily,
          css.fontSize,
          css.fontWeight,
          css.letterSpacing,
          css.color,
          css.padding,
          css.backgroundColor,
          css.border,
          css.borderLeft,
          css.borderRadius,
          css.boxShadow,
          css.height,
          css.gap,
          css.lineHeight,
        ];
      }),
    );
  }
  const widths = [320, 360, 393, 768, 1024, 1440];
  async function sizes() {
    const values = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 860 });
      values.push(await measure());
    }
    return values;
  }
  await page.goto("/");
  await expect(logo).toHaveAttribute("href", "/");
  const home = await sizes();
  await page.goto("/account");
  await expect(logo).toBeVisible();
  expect(await sizes()).toEqual(home);
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      url: "http://127.0.0.1:3300",
      httpOnly: true,
    },
  ]);
  for (const route of [
    "dashboard",
    "account",
    "organizations",
    "my-readings",
    "review",
  ]) {
    await page.goto("/" + route);
    await expect(logo).toHaveAttribute("href", "/");
    await expect(
      page.getByRole("link", { name: "Organizations", exact: true }),
    ).toBeVisible();
    expect(await sizes()).toEqual(home);
  }
});
