import { defineConfig } from "@playwright/test";
import workspace from "./playwright.workspace.config";

// Each selected spec supplies its own offline map and public API responses.
export default defineConfig({
  ...workspace,
  testMatch: [
    "**/{location-export,location-list-live,location-live,map-measurements,map-presentation,map-reading-labels,map-view-sharing,search}.spec.ts",
  ],
  outputDir: "artifacts/offline-tests",
  use: {
    ...workspace.use,
    launchOptions: { args: ["--proxy-server=http://127.0.0.1:1"] },
  },
});
