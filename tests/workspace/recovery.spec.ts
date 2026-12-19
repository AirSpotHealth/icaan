import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
const fixture = "http://127.0.0.1:3301";

test.beforeEach(async ({ context, request }) => {
  await request.post(`${fixture}/test/reset`, { data: {} });
  await context.route(/https:\/\//, (route) => route.abort());
});
async function requestLink(page: Page, request: APIRequestContext) {
  await page.goto("/account/forgot-password");
  await page.getByLabel("Email address").fill("isolated-user@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
  const state = await (await request.get(`${fixture}/test/recovery`)).json();
  return state.callback as string;
}
async function openEmail(page: Page, callback: string) {
  // A different site exercises real SameSite behaviour without external traffic.
  await page.route("http://mail.fixture.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><a href="${callback.replaceAll("&", "&amp;")}">Reset your ICAAN password</a>`,
    }),
  );
  await page.goto("http://mail.fixture.test/inbox");
  await page.getByRole("link", { name: "Reset your ICAAN password" }).click();
}

test("email recovery exchanges browser-bound PKCE and updates without signing in", async ({
  page,
  context,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const callback = await requestLink(page, request);
  await openEmail(page, callback);
  await expect(
    page.getByRole("heading", { name: "Choose a new password" }),
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  let cookies = await context.cookies();
  expect(
    cookies.filter((c) => ["icaan_session", "icaan_refresh"].includes(c.name)),
  ).toHaveLength(0);
  expect(cookies.find((c) => c.name === "icaan_recovery")).toMatchObject({
    httpOnly: true,
  });
  await page
    .getByLabel("New password", { exact: true })
    .fill("Isolated-only-password-123");
  await page
    .getByRole("button", { name: "Show password", exact: true })
    .click();
  await expect(
    page.getByLabel("New password", { exact: true }),
  ).toHaveAttribute("type", "text");
  await page
    .getByRole("button", { name: "Hide password", exact: true })
    .click();
  if (test.info().project.name === "mobile")
    await page.setViewportSize({ width: 320, height: 640 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({
    path: `artifacts/recovery-reset-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(
    page.getByRole("heading", { name: "Password updated" }),
  ).toBeFocused();
  cookies = await context.cookies();
  expect(cookies.filter((c) => c.name.startsWith("icaan_"))).toHaveLength(0);
  expect(
    await (await request.get(`${fixture}/test/recovery`)).json(),
  ).toMatchObject({
    requests: 1,
    exchanges: 1,
    updates: 1,
    revocations: 1,
    passwordFields: ["password"],
  });
  await page.goto(callback);
  await expect(
    page.getByRole("heading", { name: "Reset your password" }),
  ).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "expired",
  );
  expect(
    await (await request.get(`${fixture}/test/recovery`)).json(),
  ).toHaveProperty("exchanges", 1);
  expect(errors).toEqual([]);
});

test("password update outage preserves the form for retry; expired access offers a new link", async ({
  page,
  request,
}) => {
  const callback = await requestLink(page, request);
  await page.goto(callback);
  await request.post(`${fixture}/test/recovery-mode`, {
    data: { passwordMode: "outage" },
  });
  const password = page.getByLabel("New password", { exact: true });
  await password.fill("Isolated-only-password-123");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "couldn’t confirm",
  );
  await expect(password).toHaveValue("Isolated-only-password-123");
  await request.post(`${fixture}/test/recovery-mode`, {
    data: { passwordMode: "expired" },
  });
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "expired",
  );
  await page.getByRole("link", { name: "Request a new reset link" }).click();
  await expect(page.getByLabel("Email address")).toBeVisible();
  expect(
    await (await request.get(`${fixture}/test/recovery`)).json(),
  ).toMatchObject({ updates: 2, revocations: 0 });
});

test("failed email request can retry and wrong-browser links show a useful recovery screen", async ({
  page,
  request,
}) => {
  await request.post(`${fixture}/test/recovery-mode`, {
    data: { requestMode: "outage" },
  });
  await page.goto("/account");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(
    page.getByRole("heading", { name: "Reset your password" }),
  ).toBeVisible();
  const email = page.getByLabel("Email address");
  await email.fill("isolated-user@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "couldn’t request",
  );
  await expect(email).toHaveValue("isolated-user@example.test");
  await request.post(`${fixture}/test/recovery-mode`, {
    data: { requestMode: "ok" },
  });
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Try another email" }).click();
  await expect(email).toBeFocused();
  await page.goto("/api/account/recovery/callback?code=wrong&nonce=wrong");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "different browser",
  );
  await page.screenshot({
    path: `artifacts/recovery-expired-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("normal login cannot reset a password and cross-origin requests never reach identity", async ({
  page,
  context,
  request,
}) => {
  await context.addCookies([
    {
      name: "icaan_session",
      value: "isolated-reviewer",
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    },
  ]);
  const denied = await page.request.post("/api/account/password", {
    headers: { origin: "http://127.0.0.1:3300" },
    data: { password: "Isolated-only-password-123" },
  });
  expect(denied.status()).toBe(401);
  const csrf = await page.request.post("/api/account/recovery", {
    headers: { origin: "http://mail.fixture.test" },
    data: { email: "isolated-user@example.test" },
  });
  expect(csrf.status()).toBe(403);
  expect(
    await (await request.get(`${fixture}/test/recovery`)).json(),
  ).toMatchObject({ requests: 0, exchanges: 0, updates: 0 });
});

test("a server-rendered sign-in form never puts credentials in a URL without JavaScript", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    await context.route(/https:\/\//, (route) => route.abort());
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:3300/account");
    await page.getByLabel("Email address").fill("isolated-user@example.test");
    await page
      .getByLabel("Password", { exact: false })
      .first()
      .fill("Isolated-only-password-123");
    const request = page.waitForRequest(
      (r) => new URL(r.url()).pathname === "/api/account",
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const submitted = await request;
    expect(submitted.method()).toBe("POST");
    expect(new URL(submitted.url()).search).toBe("");
    expect(new URL(page.url()).search).toBe("");
  } finally {
    await context.close();
  }
});
