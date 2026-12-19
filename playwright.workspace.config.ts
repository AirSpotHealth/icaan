import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testMatch: ["**/workspace/**/*.spec.ts", "**/contribute.spec.ts"],
  testIgnore: process.env.ICAAN_BROWSER_API
    ? []
    : ["**/participation.spec.ts", "**/automatic.spec.ts"],
  outputDir: "artifacts/workspace-tests",
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3300", trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "node tests/workspace/server.mjs",
    url: "http://127.0.0.1:3300/review",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
