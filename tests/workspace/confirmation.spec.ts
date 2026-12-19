import { test, expect } from "@playwright/test";
const fixture = "http://127.0.0.1:3301";
const origin = "http://127.0.0.1:3300";
test.beforeEach(async ({ context, request }) => {
  await request.post(`${fixture}/test/reset`, { data: {} });
  await context.route(/https:\/\//, (route) => route.abort());
});
test("expired confirmation offers a safe email-only retry without adopting tokens", async ({
  page,
  context,
  request,
}) => {
  await page.goto(
    "/account#access_token=UNTRUSTED_TOKEN&error_code=otp_expired&error_description=PRIVATE_UPSTREAM_DETAIL",
  );
  await expect(
    page.getByRole("heading", { name: "Confirm your email" }),
  ).toBeVisible();
  await expect(page).toHaveURL(`${origin}/account`);
  await expect(page.getByRole("status")).toContainText(
    "expired or already been used",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(
    "PRIVATE_UPSTREAM_DETAIL",
  );
  await page.getByLabel("Email address").fill("isolated@example.test");
  await page.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
  expect(
    (await (await request.get(`${fixture}/test/confirmation`)).json()).requests,
  ).toEqual([{ type: "signup", email: "isolated@example.test" }]);
  expect(
    (await context.cookies()).some((c) => c.name === "icaan_session"),
  ).toBe(false);
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(
    page.getByRole("heading", { name: "Confirm your email" }),
  ).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
});
test("resend does not disclose account existence and preserves rate-limit/outage errors", async ({
  request,
}) => {
  for (const upstream of [200, 400, 422, 429, 503]) {
    await request.post(`${fixture}/test/reset`, {
      data: { confirmationStatus: upstream },
    });
    const response = await request.post("/api/account", {
      headers: { Origin: origin },
      data: { action: "resend", email: "isolated@example.test" },
    });
    expect(response.status()).toBe(
      upstream === 429 ? 429 : upstream === 503 ? 503 : 200,
    );
    const body = await response.json();
    if (upstream < 429)
      expect(body).toEqual({
        message:
          "If this account needs confirmation, a new link will arrive shortly.",
      });
    expect(JSON.stringify(body)).not.toContain("PRIVATE_UPSTREAM_DETAIL");
    expect(response.headers()["set-cookie"]).toBeUndefined();
    if (upstream === 429) expect(response.headers()["retry-after"]).toBe("60");
  }
});
test("invalid and cross-origin resend never reaches the identity service", async ({
  request,
}) => {
  for (const [email, requestOrigin, status] of [
    ["invalid", origin, 400],
    ["isolated@example.test", "https://untrusted.example", 403],
  ] as const) {
    const response = await request.post("/api/account", {
      headers: { Origin: requestOrigin },
      data: { action: "resend", email },
    });
    expect(response.status()).toBe(status);
  }
  expect(
    (await (await request.get(`${fixture}/test/confirmation`)).json()).requests,
  ).toEqual([]);
});
