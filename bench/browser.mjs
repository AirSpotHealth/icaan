// Production build required. Real basemap/provider traffic only; no fixtures or interception.
import { chromium, devices } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
if (!process.argv.includes("--allow-provider-requests"))
  throw Error(
    "External tests disabled. Explicit opt-in and a small run budget are required.",
  );
const runArg = process.argv.find((a) => a.startsWith("--runs="));
const budget = runArg ? Number(runArg.split("=")[1]) : 1;
if (!Number.isInteger(budget) || budget < 1 || budget > 3)
  throw Error(
    "Use --runs=1..3; larger provider tests require a separately agreed budget",
  );
process.loadEnvFile(".env");
if (!process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN)
  throw Error(
    "Mapbox preview token required; refusing to report a blank map as usable",
  );
const browser = await chromium.launch();
const results = [];
const repetitions = budget;
try {
  for (let i = 0; i < repetitions; i++) {
    const context = await browser.newContext({ ...devices["Pixel 7"] });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400)
        errors.push(`${new URL(r.url()).hostname}: HTTP ${r.status()}`);
    });
    await page.addInitScript(() => {
      window.__perf = { longTasks: [], frames: [], last: 0, recording: false };
      new PerformanceObserver((list) => {
        for (const e of list.getEntries())
          window.__perf.longTasks.push(e.duration);
      }).observe({ type: "longtask", buffered: true });
      const frame = (t) => {
        const p = window.__perf;
        if (p.recording && p.last) p.frames.push(t - p.last);
        p.last = t;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 80,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (2 * 1024 * 1024) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.goto("http://localhost:3000/");
    await page.waitForFunction(
      () => performance.getEntriesByName("icaan:map-ready").length > 0,
      {},
      { timeout: 30000 },
    );
    const container = await page.locator(".map-canvas").boundingBox();
    if (!container || container.height < 300)
      throw Error("Map container is clipped; timing invalid");
    const ready = await page.evaluate(
      () => performance.getEntriesByName("icaan:map-ready")[0].startTime,
    );
    await page.evaluate(() => {
      window.__perf.recording = true;
    });
    const box = await page.locator(".mapboxgl-canvas").boundingBox();
    for (let j = 0; j < 6; j++) {
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4, {
        steps: 30,
      });
      await page.mouse.up();
      await page.mouse.wheel(0, j % 2 ? 300 : -300);
      await page.waitForTimeout(400);
    }
    const timing = await page.evaluate(() => {
      window.__perf.recording = false;
      return window.__perf;
    });
    const frames = timing.frames.sort((a, b) => a - b);
    results.push({
      readyMs: ready,
      frameP95Ms: frames[Math.floor((frames.length - 1) * 0.95)],
      framesOver33ms: frames.filter((x) => x > 33.34).length,
      frameSamples: frames.length,
      longTasks: timing.longTasks,
      errors,
    });
    if (i === 0)
      await page.screenshot({ path: "artifacts/performance-mobile.png" });
    await context.close();
    console.log(
      JSON.stringify({ run: i + 1, total: repetitions, readyMs: ready }),
    );
  }
} finally {
  await browser.close();
}
const sorted = results.map((r) => r.readyMs).sort((a, b) => a - b);
const report = {
  profile: {
    device: "Pixel 7 emulation, not physical hardware",
    cpuSlowdown: 4,
    network: "9 Mbps down / 2 Mbps up / 80ms latency",
    cache: "disabled, new context every run",
    repetitions,
    host: os.type(),
    arch: os.arch(),
    cpu: os.cpus()[0].model,
    build: readFileSync("apps/web/.next/BUILD_ID", "utf8").trim(),
  },
  mapReadyP95Ms: sorted[Math.ceil(repetitions * 0.95) - 1],
  runs: results,
  limitations: [
    "Local API/database and host-emulated CPU; not production or physical mobile",
    "Provider-keyed real map required; network charges possible",
    "Does not measure live commit-to-paint latency",
  ],
};
mkdirSync("artifacts", { recursive: true });
writeFileSync(
  "artifacts/browser-performance.json",
  JSON.stringify(report, null, 2) + "\n",
);
console.log(
  JSON.stringify({
    mapReadyP95Ms: report.mapReadyP95Ms,
    runs: results.length,
    errors: results.flatMap((r) => r.errors).length,
  }),
);
if (report.mapReadyP95Ms > 3000 || results.some((r) => r.errors.length))
  process.exitCode = 1;
