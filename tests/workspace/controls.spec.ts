import { test, expect } from "@playwright/test";
if (process.env.ICAAN_BROWSER_API === "http://127.0.0.1:3315") {
  test("manage the signed-in account through the local Go API", async ({
    page,
    context,
  }) => {
    const start = async () => {
      await page.goto("http://127.0.0.1:3315/local-preview");
      await expect(page.getByLabel("Sign-in email")).toHaveValue(
        "reviewer@example.test",
      );
    };
    const signedOut = async () => {
      await expect
        .poll(async () =>
          (await context.cookies()).filter((c) => c.name === "icaan_session"),
        )
        .toHaveLength(0);
    };
    const click = async (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    await start();
    await click("Security");
    await click("Sign out device");
    await expect(page.getByText("Other session")).toHaveCount(0);
    await click("Privacy & data");
    const credit = page.getByRole("switch", { name: /Credit my profile/ });
    await credit.click();
    await expect(credit).toBeChecked();
    await page.reload();
    await click("Privacy & data");
    await expect(credit).toBeChecked();
    await click("Security");
    await click("Send reset code");
    await page.getByLabel("Email code").fill("654321");
    await page.getByLabel("New password").fill("ExampleOnly123!");
    await click("Reset password and sign out");
    await signedOut();
    await start();
    await click("Privacy & data");
    await page.getByText("Permanently delete my account").click();
    await page.getByLabel("Confirm deletion").fill("DELETE");
    await click("Delete account permanently");
    await signedOut();
  });
}
