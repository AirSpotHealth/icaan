import {
  devices,
  expect,
  test,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, platform } from "node:os";
import { PbfWriter } from "pbf";
import type { Map as GLMap } from "mapbox-gl";

test.use({
  trace: "off",
  // Chromium bypasses proxies for loopback. Other connections fail closed.
  launchOptions: { args: ["--proxy-server=http://127.0.0.1:1"] },
});

const origin = "http://localhost:3000";
const apiOrigin = "http://localhost:8080";
const start = [151.2, -33.88] as const;
const url = `${origin}/?view=1&lng=${start[0]}&lat=${start[1]}&zoom=15.3`;
const venue = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Isolated performance venue",
  address: "Browser fixture only",
  latitude: start[1],
  longitude: start[0],
  observedAt: "2026-11-28T05:00:00Z",
  co2: 740,
  revision: 1,
};
const style = {
  version: 8,
  glyphs: "https://fixture.invalid/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [
    {
      id: "base",
      type: "background",
      paint: { "background-color": "#eef1f2" },
    },
  ],
};

function venueTile(path: string) {
  const [, z, x, y] = path.match(/\/tiles\/(\d+)\/(\d+)\/(\d+)$/)!.map(Number);
  const latitude = (start[1] * Math.PI) / 180;
  const tileX = ((start[0] + 180) / 360) * 2 ** z;
  const tileY = ((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2) * 2 ** z;
  if (Math.floor(tileX) !== x || Math.floor(tileY) !== y)
    return Buffer.alloc(0);
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_, layer) => {
      layer.writeStringField(1, "venues");
      const properties = {
        id: venue.id,
        co2: venue.co2,
        count: 1,
        label_candidate: false,
        observed_epoch: Date.parse(venue.observedAt) / 1000,
      };
      layer.writeMessage(
        2,
        (_, feature) => {
          feature.writePackedVarint(
            2,
            Object.keys(properties).flatMap((_, i) => [i, i]),
          );
          feature.writeVarintField(3, 1);
          feature.writePackedVarint(4, [
            9,
            Math.floor((tileX - x) * 4096) * 2,
            Math.floor((tileY - y) * 4096) * 2,
          ]);
        },
        null,
      );
      for (const [key, value] of Object.entries(properties)) {
        layer.writeStringField(3, key);
        layer.writeMessage(
          4,
          (value, entry) => {
            if (typeof value === "string") entry.writeStringField(1, value);
            else if (typeof value === "boolean")
              entry.writeBooleanField(7, value);
            else entry.writeVarintField(5, value);
          },
          value,
        );
      }
      layer.writeVarintField(5, 4096);
      layer.writeVarintField(15, 2);
    },
    null,
  );
  return Buffer.from(tile.finish());
}

type Probe = {
  map?: GLMap;
  firstSensorMs?: number;
  frames: number[];
  longTasks: { startMs: number; durationMs: number }[];
  layouts: { layer: string; atMs: number }[];
  liveReceiptMs?: number;
  liveVisibleMs?: number;
  searchRequestMs?: number;
  searchVisibleMs?: number;
  tapMs?: number;
  detailVisibleMs?: number;
  errors: string[];
  captureFrames: boolean;
};

declare global {
  interface Window {
    mapJourney: Probe;
  }
}

async function installProbe(context: BrowserContext) {
  await context.addInitScript(
    ({ name, id }) => {
      const probe: Probe = {
        frames: [],
        longTasks: [],
        layouts: [],
        errors: [],
        captureFrames: false,
      };
      window.mapJourney = probe;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          probe.longTasks.push({
            startMs: entry.startTime,
            durationMs: entry.duration,
          });
      }).observe({ type: "longtask", buffered: true });
      let previousFrame: number | undefined;
      const frame = (time: number) => {
        if (probe.captureFrames && previousFrame !== undefined)
          probe.frames.push(time - previousFrame);
        previousFrame = probe.captureFrames ? time : undefined;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (new URL(entry.name).pathname === "/api/v1/search")
            probe.searchRequestMs = entry.startTime;
        }
      }).observe({ type: "resource", buffered: true });
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (event.target instanceof HTMLCanvasElement)
            probe.tapMs = performance.now();
        },
        { capture: true },
      );
      const dom = new MutationObserver(() => {
        if (
          probe.searchVisibleMs === undefined &&
          [...document.querySelectorAll('[role="option"]')].some((option) =>
            option.textContent?.includes(name),
          )
        )
          probe.searchVisibleMs = performance.now();
        if (
          probe.tapMs !== undefined &&
          probe.detailVisibleMs === undefined &&
          document.querySelector(".location-details .detail-value strong")
            ?.textContent === "740"
        )
          probe.detailVisibleMs = performance.now();
      });
      dom.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      window.addEventListener("icaan:benchmark-map", (event) => {
        const map: GLMap = (event as CustomEvent<GLMap>).detail;
        probe.map = map;
        const setLayout = map.setLayoutProperty;
        map.setLayoutProperty = function (layer, property, ...rest) {
          if (
            property === "text-field" &&
            ["reading-values", "live-reading-values"].includes(layer)
          )
            probe.layouts.push({ layer, atMs: performance.now() });
          return setLayout.call(this, layer, property, ...rest);
        };
        map.on("error", (event) => probe.errors.push(event.error.message));
        map.on("render", () => {
          if (
            probe.firstSensorMs === undefined &&
            map.getLayer("points") &&
            map
              .queryRenderedFeatures({ layers: ["points"] })
              .some((feature) => feature.properties?.id === id)
          )
            probe.firstSensorMs = performance.now();
          if (probe.liveVisibleMs !== undefined || !map.getLayer("live-points"))
            return;
          const receipt = performance
            .getEntriesByName("icaan:benchmark-live-received")
            .at(-1) as PerformanceMark | undefined;
          if (receipt?.detail !== 2) return;
          if (
            map
              .queryRenderedFeatures({ layers: ["live-points"] })
              .some(
                (feature) =>
                  feature.properties?.id === id &&
                  feature.properties?.co2 === 840,
              )
          ) {
            probe.liveReceiptMs = receipt.startTime;
            probe.liveVisibleMs = performance.now();
          }
        });
      });
    },
    { name: venue.name, id: venue.id },
  );
}

async function nextIdle(page: Page) {
  await page.waitForFunction(
    () => window.mapJourney.map?.loaded() && !window.mapJourney.map.isMoving(),
    {},
    { timeout: 10_000 },
  );
}

async function journey(page: Page, mobile: boolean, warm: boolean) {
  if (warm) await page.goto("about:blank");
  await page.goto(url);
  await page.waitForFunction(
    () => window.mapJourney.firstSensorMs !== undefined,
    {},
    { timeout: 10_000 },
  );
  await nextIdle(page);
  const initialCache = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          new URL(entry.name).pathname.startsWith("/_next/static/"),
      )
      .reduce(
        (result, entry) => {
          result.assets++;
          if (entry.transferSize === 0) result.zeroTransfer++;
          return result;
        },
        { assets: 0, zeroTransfer: 0 },
      ),
  );
  if (warm) expect(initialCache.zeroTransfer).toBeGreaterThan(0);
  else expect(initialCache.zeroTransfer).toBe(0);

  const search = page.getByRole("combobox", { name: "Find a place" });
  await search.fill(venue.name);
  await expect(page.getByRole("option")).toContainText(venue.name);
  await search.press("Escape");
  const pan = await page.evaluate(async ([lng, lat]) => {
    const probe = window.mapJourney;
    const map = probe.map!;
    const layoutStart = probe.layouts.length;
    const startMs = performance.now();
    probe.captureFrames = true;
    for (const [dx, dy, zoom] of [
      [0.002, 0.001, 15.6],
      [-0.002, -0.001, 15.1],
      [0, 0, 15.3],
    ]) {
      await new Promise<void>((resolve) => {
        map.once("moveend", () => resolve());
        map.easeTo({
          center: [lng + dx, lat + dy],
          zoom,
          duration: 700,
          easing: (t) => t,
        });
      });
    }
    probe.captureFrames = false;
    return {
      startMs,
      endMs: performance.now(),
      layouts: probe.layouts.slice(layoutStart),
    };
  }, start);
  await nextIdle(page);
  const { x, y } = await page.evaluate(([lng, lat]) => {
    const map = window.mapJourney.map!;
    const point = map.project([lng, lat]);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: point.x + box.left, y: point.y + box.top };
  }, start);
  // Exercise the outer edge of the touch target beside the smaller mobile circle.
  if (mobile) await page.touchscreen.tap(x - 7, y);
  else await page.mouse.click(x, y);
  await expect(
    page.locator(".location-details .detail-value strong"),
  ).toHaveText("740");
  return { pan, initialCache };
}

async function verifyLabelClock(page: Page) {
  await nextIdle(page);
  const writes = () => page.evaluate(() => window.mapJourney.layouts.length);
  const initial = await writes();
  const now = await page.evaluate(() => Date.now());
  await page.evaluate(() => window.mapJourney.map!.jumpTo({ zoom: 13 }));
  await page.clock.setFixedTime(new Date(now + 61_000));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(await writes()).toBe(initial);
  await page.evaluate(() => window.mapJourney.map!.jumpTo({ zoom: 15 }));
  expect(await writes()).toBe(initial + 2);

  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.setFixedTime(new Date(now + 122_000));
  await page.evaluate(() => window.mapJourney.map!.jumpTo({ zoom: 15.1 }));
  expect(await writes()).toBe(initial + 2);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(await writes()).toBe(initial + 4);

  await page.getByRole("button", { name: "Close location details" }).click();
  await page.evaluate(() => window.mapJourney.map!.jumpTo({ zoom: 13 }));
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Show on map").selectOption("temperature");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect.poll(writes).toBe(initial + 6);
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.stringify(
          window.mapJourney.map!.getLayoutProperty(
            "reading-values",
            "text-field",
          ),
        ),
      ),
    )
    .toContain("°C");
}

test("profile the production map from first sensor through a visible live update", async ({
  browser,
}, info) => {
  test.skip(
    process.env.ICAAN_MAP_JOURNEY_BENCH !== "1",
    "Opt-in provider-blocked production profiling",
  );
  test.setTimeout(150_000);
  const mobile = info.project.name === "mobile";
  const label = process.env.ICAAN_BENCH_LABEL ?? "current";
  const expectStableLayout =
    process.env.ICAAN_EXPECT_STABLE_LABEL_LAYOUT === "1";
  if (!/^[a-z0-9-]+$/.test(label)) throw Error("Invalid benchmark label");
  const runs = [];
  for (let pair = 0; pair < 3; pair++) {
    const context = await browser.newContext({
      ...devices[mobile ? "Pixel 7" : "Desktop Chrome"],
      serviceWorkers: "block",
    });
    try {
      await installProbe(context);
      let detail = venue;
      let sendLive: ((revision: number) => void) | undefined;
      let tileRequests: string[] = [];
      let blocked = 0;
      let cancelled = 0;
      await context.routeWebSocket("**/*", (socket) => {
        const ws = new URL(socket.url());
        if (
          ws.hostname !== "localhost" ||
          ws.port !== "8080" ||
          ws.pathname !== "/api/v1/live"
        )
          return socket.close();
        sendLive = (revision) =>
          socket.send(
            JSON.stringify({
              type: revision === 1 ? "snapshot" : "delta",
              revision,
              resync: false,
              count: 1,
              points: revision === 1 ? [] : [detail],
            }),
          );
        sendLive(1);
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const cdp = await context.newCDPSession(page);
      const handleInterception = (operation: Promise<unknown>) =>
        operation.catch((error: Error) => {
          // Camera and metric changes can cancel a request while CDP is replying.
          if (error.message.includes("Invalid InterceptionId")) cancelled++;
          else errors.push(error.message);
        });
      // Selective interception leaves the Next static assets on the real cache path.
      cdp.on("Fetch.requestPaused", ({ requestId, request: paused }) => {
        const request = new URL(paused.url);
        const { origin: host, pathname } = request;
        const fulfill = (body: Buffer, type: string) =>
          handleInterception(
            cdp.send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: "Access-Control-Allow-Origin", value: origin },
                { name: "Content-Type", value: type },
              ],
              body: body.toString("base64"),
            }),
          );
        const json = (value: unknown) =>
          fulfill(Buffer.from(JSON.stringify(value)), "application/json");
        if (
          host === "https://api.mapbox.com" &&
          pathname.startsWith("/styles/v1/")
        )
          return json(style);
        if (
          host === "https://fixture.invalid" &&
          pathname.startsWith("/fonts/")
        )
          return fulfill(Buffer.alloc(0), "application/x-protobuf");
        if (host === apiOrigin) {
          if (pathname.startsWith("/api/v1/map/tiles/")) {
            tileRequests.push(pathname + request.search);
            return fulfill(
              venueTile(pathname),
              "application/vnd.mapbox-vector-tile",
            );
          }
          if (pathname === "/api/v1/map/snapshot")
            return json({ revision: 1, truncated: false, points: [venue] });
          if (
            pathname === "/api/v1/search" &&
            request.searchParams.get("external") === "false"
          )
            return json({
              venues: [venue],
              places: [],
              externalStatus: "disabled",
            });
          if (pathname === `/api/v1/venues/${venue.id}`) return json(detail);
        }
        blocked++;
        return handleInterception(
          cdp.send("Fetch.failRequest", {
            requestId,
            errorReason: "BlockedByClient",
          }),
        );
      });
      await cdp.send("Fetch.enable", {
        patterns: [
          { urlPattern: "https://*" },
          { urlPattern: `${apiOrigin}/*` },
        ],
      });
      await cdp.send("Emulation.setCPUThrottlingRate", {
        rate: mobile ? 4 : 1,
      });
      for (const warm of [false, true]) {
        detail = venue;
        sendLive = undefined;
        tileRequests = [];
        blocked = 0;
        cancelled = 0;
        const { pan, initialCache } = await journey(page, mobile, warm);
        await nextIdle(page);
        expect(sendLive).toBeDefined();
        detail = { ...venue, co2: 840, revision: 2 };
        sendLive!(2);
        await page.waitForFunction(
          () => window.mapJourney.liveVisibleMs !== undefined,
          {},
          { timeout: 10_000 },
        );
        await expect(
          page.locator(".location-details .detail-value strong"),
        ).toHaveText("840");
        const timing = await page.evaluate(() => {
          const probe = window.mapJourney;
          return {
            firstSensorMs: probe.firstSensorMs!,
            searchMs: probe.searchVisibleMs! - probe.searchRequestMs!,
            tapToDetailMs: probe.detailVisibleMs! - probe.tapMs!,
            liveReceiptToRenderMs: probe.liveVisibleMs! - probe.liveReceiptMs!,
            frames: probe.frames,
            longTasks: probe.longTasks,
            errors: probe.errors,
          };
        });
        expect(timing.errors).toEqual([]);
        expect(errors).toEqual([]);
        for (const value of [
          timing.firstSensorMs,
          timing.searchMs,
          timing.tapToDetailMs,
          timing.liveReceiptToRenderMs,
        ])
          expect(Number.isFinite(value) && value >= 0).toBe(true);
        const { frames, ...metrics } = timing;
        frames.sort((a, b) => a - b);
        expect(frames.length).toBeGreaterThan(20);
        if (expectStableLayout) expect(pan.layouts).toEqual([]);
        runs.push({
          cache: warm ? "warm" : "cold",
          initialCache,
          ...metrics,
          pan,
          frameSamples: frames.length,
          frameP95Ms: frames[Math.ceil(frames.length * 0.95) - 1],
          frameIntervalsOver33_34Ms: frames.filter((value) => value > 33.34)
            .length,
          estimatedMissed60HzFrames: frames.reduce(
            (n, value) => n + Math.max(0, Math.round(value / (1000 / 60)) - 1),
            0,
          ),
          tileRequests: tileRequests.length,
          duplicateTileRequests:
            tileRequests.length - new Set(tileRequests).size,
          blocked,
          cancelled,
        });
        if (expectStableLayout && pair === 2 && warm)
          await verifyLabelClock(page);
      }
    } finally {
      await context.close();
    }
  }
  const report = {
    build: readFileSync("apps/web/.next/BUILD_ID", "utf8").trim(),
    source: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    mapCanvasSHA256: createHash("sha256")
      .update(readFileSync("apps/web/components/map-canvas.tsx"))
      .digest("hex"),
    profile: info.project.name,
    browser: browser.version(),
    host: platform(),
    cpu: cpus()[0].model,
    cpuSlowdown: mobile ? 4 : 1,
    viewport: devices[mobile ? "Pixel 7" : "Desktop Chrome"].viewport,
    deviceScaleFactor:
      devices[mobile ? "Pixel 7" : "Desktop Chrome"].deviceScaleFactor,
    network: "loopback, unthrottled; all provider traffic intercepted",
    dataset:
      "one fixed, timestamped synthetic MVT venue with an injected WebSocket revision",
    externalRequestsSent: 0,
    labelClockVerified: expectStableLayout,
    runs,
  };
  writeFileSync(
    `artifacts/map-journey-${label}-${info.project.name}.json`,
    JSON.stringify(report, null, 2) + "\n",
  );
});
