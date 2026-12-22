import { test, expect } from "@playwright/test";
if (
  process.env.ICAAN_WORKSPACE_PREVIEW === "1" &&
  !process.env.ICAAN_BROWSER_API
) {
  test("local settings and organization preview uses only isolated data", async ({
    page,
  }, info) => {
    await page.goto("/local-preview");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const shot = async (name: string) => {
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBeTruthy();
      await page.screenshot({
        path: info.outputPath(name + ".png"),
        fullPage: true,
      });
    };
    await expect(page.getByLabel("Sign-in email")).toHaveValue(
      "reviewer@example.test",
    );
    await shot("profile");
    await page.getByLabel("Display name").fill("Preview Reviewer");
    await button("Save profile").click();
    await expect(page.getByRole("status")).toHaveText("Profile saved.");
    await button("Security").click();
    await shot("security");
    await button("Preview password reset").click();
    await expect(page.getByRole("status")).toContainText("No email");
    const revoke = button("Sign out device");
    if (await revoke.isVisible()) {
      await revoke.click();
      await expect(revoke).toHaveCount(0);
    }
    await button("Privacy & data").click();
    await page.getByRole("switch").click();
    await expect(page.getByRole("status")).toContainText("Updated");
    const download = page.waitForEvent("download");
    await button("Download data").click();
    expect((await download).suggestedFilename()).toBe("icaan-data.json");
    await shot("privacy");
    await button("Preferences").click();
    await shot("preferences");
    await page.goto("/organizations");
    await button("Manage").click();
    await shot("overview");
    await button("Devices").click();
    await shot("devices");
    await button("API keys").click();
    await page.getByText("Create API key", { exact: true }).click();
    await page.getByLabel("Device label").fill("Temporary device");
    await button("Generate API key").click();
    await expect(page.getByRole("status")).toContainText("preview-only-");
    await button("I have saved this key").click();
    await expect(page.getByText("Temporary device").first()).toBeVisible();
    await page.goto("/dashboard");
    await expect(
      page.getByText("Library · reading room").first(),
    ).toBeVisible();
    await shot("dashboard");
    await page.goto("/my-readings");
    await shot("readings");
    await page.goto("/review");
    await shot("review");
  });
}
