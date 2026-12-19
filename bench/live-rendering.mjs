// Isolated live-protocol workload. Never contacts Mapbox/Geoapify or writes data.
// Real local MVT responses + a blank test style; not a basemap/FPS acceptance test.
import { chromium, devices } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
const reportArg = process.argv.find((a) => a.startsWith("--report="));
const reportPath =
  reportArg?.slice("--report=".length) ?? "artifacts/live-rendering.json";
if (!/^artifacts\/[a-z0-9_-]+\.json$/i.test(reportPath))
  throw Error("Use a JSON report directly under artifacts/");
const runs = Number(
  process.argv.find((a) => a.startsWith("--runs="))?.split("=")[1] ?? 3,
);
if (!Number.isInteger(runs) || runs < 1 || runs > 5)
  throw Error("Use --runs=1..5");
const snapshot = await (
  await fetch(
    "http://localhost:8080/api/v1/map/snapshot?west=-180&south=-85&east=180&north=85",
  )
).json();
if (!snapshot.points?.length || !Number.isSafeInteger(snapshot.revision))
  throw Error("Local published data required");
const style = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "isolated-test-background",
      type: "background",
      paint: { "background-color": "#eef1f2" },
    },
  ],
};
const browser = await chromium.launch();
const results = [];
try {
  for (let run = 0; run < runs; run++) {
    const context = await browser.newContext({ ...devices["Pixel 7"] });
    let styleRequests = 0,
      blockedExternal = 0;
    await context.routeWebSocket(
      (url) => !["localhost", "127.0.0.1"].includes(url.hostname),
      (route) => {
        blockedExternal++;
        return route.close();
      },
    );
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (["localhost", "127.0.0.1"].includes(url.hostname))
        return route.continue();
      if (
        url.hostname === "api.mapbox.com" &&
        url.pathname.startsWith("/styles/v1/")
      ) {
        styleRequests++;
        return route.fulfill({ json: style });
      }
      blockedExternal++;
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let socket,
      phase = "startup";
    const requests = {
      unchanged: 0,
      changed: 0,
      resync: 0,
      stale: 0,
      countChange: 0,
    };
    await page.routeWebSocket(/\/api\/v1\/live/, (ws) => {
      socket = ws;
      ws.send(
        JSON.stringify({
          type: "snapshot",
          revision: snapshot.revision,
          points: [],
          count: snapshot.points.length,
          resync: false,
        }),
      );
    });
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/map/tiles/") && phase in requests)
        requests[phase]++;
    });
    await page.addInitScript(() => {
      window.__liveBench = {
        recording: false,
        frames: [],
        longTasks: [],
        last: 0,
      };
      new PerformanceObserver((list) => {
        if (window.__liveBench.recording)
          window.__liveBench.longTasks.push(
            ...list.getEntries().map((e) => e.duration),
          );
      }).observe({ type: "longtask", buffered: true });
      const frame = (time) => {
        const state = window.__liveBench;
        if (state.recording && state.last) state.frames.push(time - state.last);
        state.last = time;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.goto("http://localhost:3000/");
    await page.waitForFunction(
      () => performance.getEntriesByName("icaan:map-ready").length > 0,
    );
    await page.waitForTimeout(250);
    if (!socket) throw Error("Live socket never opened");
    await page.evaluate(() => {
      window.__liveBench.recording = true;
    });
    phase = "unchanged";
    let revision = snapshot.revision;
    for (let event = 0; event < 10; event++) {
      socket.send(
        JSON.stringify({
          type: "delta",
          revision: ++revision,
          points: [],
          count: snapshot.points.length,
          resync: false,
        }),
      );
      await page.waitForTimeout(1000);
    }
    const timing = await page.evaluate(() => {
      window.__liveBench.recording = false;
      return window.__liveBench;
    });
    // Empty deltas must still advance the stale-message barrier.
    phase = "stale";
    socket.send(
      JSON.stringify({
        type: "delta",
        revision: revision - 1,
        points: [{ ...snapshot.points[0], revision: revision - 1 }],
        count: snapshot.points.length,
        resync: false,
      }),
    );
    await page.waitForTimeout(500);
    phase = "changed";
    socket.send(
      JSON.stringify({
        type: "delta",
        revision: ++revision,
        points: [{ ...snapshot.points[0], revision }],
        count: snapshot.points.length,
        resync: false,
      }),
    );
    await page.waitForFunction(
      (rev) =>
        performance.getEntriesByName("icaan:live-rendered").at(-1)?.detail
          ?.revision === rev,
      revision,
    );
    phase = "resync";
    socket.send(
      JSON.stringify({
        type: "delta",
        revision: ++revision,
        points: [],
        count: snapshot.points.length,
        resync: true,
      }),
    );
    await page.waitForFunction(
      (rev) =>
        performance.getEntriesByName("icaan:live-rendered").at(-1)?.detail
          ?.revision === rev,
      revision,
    );
    phase = "countChange";
    socket.send(
      JSON.stringify({
        type: "delta",
        revision: ++revision,
        points: [],
        count: snapshot.points.length - 1,
        resync: false,
      }),
    );
    await page.waitForFunction(
      (rev) =>
        performance.getEntriesByName("icaan:live-rendered").at(-1)?.detail
          ?.revision === rev,
      revision,
    );
    const frames = timing.frames.sort((a, b) => a - b);
    results.push({
      requests,
      styleRequests,
      blockedExternal,
      externalRequestsSent: 0,
      frameP95Ms: frames[Math.ceil(frames.length * 0.95) - 1],
      frames: frames.length,
      longTasks: timing.longTasks,
      errors,
    });
    console.log(
      JSON.stringify({
        run: run + 1,
        tileRequests: requests,
        externalRequestsSent: 0,
      }),
    );
    if (
      !requests.changed ||
      !requests.resync ||
      !requests.countChange ||
      requests.stale ||
      errors.length
    )
      throw Error("Visible-change or resync path failed");
    await context.close();
  }
} finally {
  await browser.close();
}
const report = {
  time: new Date().toISOString(),
  commit: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  build: readFileSync("apps/web/.next/BUILD_ID", "utf8").trim(),
  profile: {
    host: os.type(),
    arch: os.arch(),
    cpu: os.cpus()[0].model,
    browser: "Chromium Pixel 7 emulation",
    cpuSlowdown: 4,
    network: "loopback, no network throttle",
    data: "approved local public MVT data; synthetic WebSocket revisions; empty basemap style",
    messagesPerRun: 10,
    messagesPerSecond: 1,
    repetitions: runs,
  },
  results,
  limitations: [
    "Measures unnecessary tile request churn only; not full basemap load time or physical-device FPS",
    "Synthetic protocol events; not commit-to-paint ingestion proof",
    "No provider traffic and no database writes",
  ],
};
mkdirSync("artifacts", { recursive: true });
writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
if (
  process.argv.includes("--expect-no-empty-refresh") &&
  results.some((run) => run.requests.unchanged !== 0)
)
  process.exitCode = 1;
