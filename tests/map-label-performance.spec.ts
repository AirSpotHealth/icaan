import { test, expect } from "@playwright/test";
import { venuePointRadius } from "../apps/web/lib/map-presentation";
import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpus, platform, release } from "node:os";
import {
  readingBadgeImage,
  readingLabelCandidates,
  readingLabelLayers,
} from "../apps/web/lib/map-reading-labels";

test.use({ trace: "off" });

test("compare warm dense-map pan and zoom with circles and value labels", async ({
  page,
  context,
  browser,
}) => {
  test.skip(
    process.env.ICAAN_RENDER_BENCH !== "1",
    "Opt-in isolated rendering measurement; no provider usage",
  );
  test.setTimeout(120000);
  let blockedRequests = 0;
  await page.route("**/*", (route) => {
    if (route.request().url() === "http://localhost:3000/__label_performance")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:12px sans-serif}p{margin:0;height:30px}#map{height:calc(100dvh - 30px)}</style><p>Isolated synthetic density benchmark · 10,000 locations</p><div id="map"></div>',
      });
    blockedRequests++;
    return route.abort();
  });
  await page.goto("http://localhost:3000/__label_performance");
  await page.addScriptTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.js"),
  });
  await page.addStyleTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.css"),
  });
  await page.addScriptTag({
    content: `window.makeReadingBadge=${readingBadgeImage.toString()};window.pickReadingLabels=${readingLabelCandidates.toString()};window.readingLayers=${JSON.stringify(readingLabelLayers("co2", "ppm", 0, 1793491200))};`,
  });
  const cdp = await context.newCDPSession(page);
  const slowdown = test.info().project.name === "mobile" ? 4 : 1;
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
  const baseline = process.env.ICAAN_DENSE_BASELINE === "1";
  const setup = await page.evaluate(
    async (radius) => {
      const features = Array.from({ length: 10000 }, (_, i) => ({
        type: "Feature" as const,
        properties: {
          id: `isolated-${i}`,
          co2: 400 + ((i * 37) % 1800),
          count: 1,
          observed_epoch: 1793491200 - (i % 240) * 60,
        },
        geometry: {
          type: "Point" as const,
          coordinates: [
            151.2 + ((i % 100) - 50) * 0.00012,
            -33.88 + (Math.floor(i / 100) - 50) * 0.0001,
          ],
        },
      }));
      const candidates = window.pickReadingLabels(
        features.map((f) => ({
          id: f.properties.id,
          longitude: f.geometry.coordinates[0],
          latitude: f.geometry.coordinates[1],
        })),
        15,
      );
      const labelled = features.map((f) => ({
        ...f,
        properties: {
          ...f.properties,
          label_candidate: candidates.has(f.properties.id),
        },
      }));
      window.readingErrors = [];
      const map = new window.mapboxgl.Map({
        container: "map",
        accessToken:
          "pk.eyJ1IjoiaXNvbGF0ZWQtZml4dHVyZSIsImEiOiJmaXh0dXJlIn0.invalid",
        localFontFamily: "Arial",
        fadeDuration: 0,
        center: [151.2, -33.88],
        zoom: 15.3,
        attributionControl: false,
        style: {
          version: 8,
          glyphs: "https://fixture.invalid/fonts/{fontstack}/{range}.pbf",
          sources: {
            venues: {
              type: "geojson",
              data: { type: "FeatureCollection", features: labelled },
            },
            live: {
              type: "geojson",
              data: { type: "FeatureCollection", features: [] },
            },
          },
          layers: [
            {
              id: "background",
              type: "background",
              paint: { "background-color": "#edf2ef" },
            },
            {
              id: "points",
              type: "circle",
              source: "venues",
              paint: {
                // All points in this street-level fixture are individual venues.
                "circle-color": "#ffffff",
                "circle-radius": radius,
                "circle-opacity": 0.9,
                "circle-stroke-color": "#283143",
                "circle-stroke-width": 2,
              },
            },
          ],
        },
      });
      window.readingMap = map;
      map.on("error", (e) => window.readingErrors.push(e.error.message));
      await new Promise<void>((resolve) => map.once("load", () => resolve()));
      map.addImage("reading-badge", window.makeReadingBadge()!, {
        pixelRatio: 2,
        stretchX: [[24, 104]],
        stretchY: [[24, 40]],
      });
      for (const original of window.readingLayers) {
        const { "source-layer": ignored, ...layer } = original;
        void ignored;
        map.addLayer(layer);
      }
      await new Promise<void>((resolve) => map.once("idle", () => resolve()));
      const gl = map.getCanvas().getContext("webgl2")!;
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      return {
        viewport: {
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
        },
        renderer: debug
          ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
          : gl.getParameter(gl.RENDERER),
        features: features.length,
        labelCandidates: candidates.size,
        pointRadius: radius,
      };
    },
    venuePointRadius(!baseline && slowdown > 1),
  );
  const runs = [];
  for (const mode of [
    "circles",
    "value",
    "age",
    "age",
    "value",
    "circles",
  ] as const) {
    const result = await page.evaluate(async (mode) => {
      const map = window.readingMap;
      map.setLayoutProperty(
        "reading-values",
        "visibility",
        mode === "circles" ? "none" : "visible",
      );
      map.setLayoutProperty("live-reading-values", "visibility", "none");
      const field = window.readingLayers[0].layout!["text-field"];
      if (!Array.isArray(field))
        throw Error("Expected reading format expression");
      map.setLayoutProperty(
        "reading-values",
        "text-field",
        mode === "age" ? field : field.slice(0, -2),
      );
      map.jumpTo({ center: [151.2, -33.88], zoom: 15.3 });
      await new Promise<void>((resolve) => map.once("idle", () => resolve()));
      await new Promise((resolve) => setTimeout(resolve, 250));
      let active = true,
        last = 0,
        frames = 0;
      const intervals: number[] = [],
        longTasks: number[] = [];
      const observer = new PerformanceObserver((list) => {
        for (const item of list.getEntries()) longTasks.push(item.duration);
      });
      observer.observe({ type: "longtask" });
      const frame = (now: number) => {
        if (!active) return;
        if (last) intervals.push(now - last);
        last = now;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      const rendered = () => {
        frames++;
      };
      map.on("render", rendered);
      const started = performance.now();
      for (const [longitude, latitude, zoom] of [
        [151.203, -33.878, 15.6],
        [151.196, -33.882, 15.0],
        [151.2, -33.88, 15.3],
      ]) {
        await new Promise<void>((resolve) => {
          map.once("moveend", () => resolve());
          map.easeTo({
            center: [longitude, latitude],
            zoom,
            duration: 2000,
            easing: (t) => t,
            essential: true,
          });
        });
      }
      const elapsed = performance.now() - started;
      active = false;
      map.off("render", rendered);
      observer.disconnect();
      const sorted = [...intervals].sort((a, b) => a - b);
      const quantile = (p: number) =>
        sorted[Math.floor((sorted.length - 1) * p)];
      return {
        mode,
        elapsedMs: elapsed,
        animationIntervals: intervals.length,
        renderEvents: frames,
        frameIntervalP50Ms: quantile(0.5),
        frameIntervalP95Ms: quantile(0.95),
        maxFrameIntervalMs: sorted.at(-1),
        intervalsOver33_34Ms: intervals.filter((n) => n > 33.34).length,
        estimatedMissed60HzFrames: intervals.reduce(
          (total, n) => total + Math.max(0, Math.round(n / (1000 / 60)) - 1),
          0,
        ),
        longTasks: {
          count: longTasks.length,
          totalMs: longTasks.reduce((sum, n) => sum + n, 0),
          maxMs: Math.max(0, ...longTasks),
        },
        visibleLabels: map.queryRenderedFeatures({ layers: ["reading-values"] })
          .length,
        markerDOM: document.querySelectorAll(".mapboxgl-marker").length,
      };
    }, mode);
    runs.push(result);
    expect(result.animationIntervals).toBeGreaterThan(30);
    expect(result.markerDOM).toBe(0);
    if (mode !== "circles") expect(result.visibleLabels).toBeGreaterThan(0);
  }
  expect(await page.evaluate(() => window.readingErrors)).toEqual([]);
  const evidence = {
    source: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    workingTree: "map-reading-label changes uncommitted",
    labelCodeSHA256: createHash("sha256")
      .update(readFileSync("apps/web/lib/map-reading-labels.ts"))
      .digest("hex"),
    timestamp: new Date().toISOString(),
    hardware: {
      platform: platform(),
      release: release(),
      cpu: cpus()[0].model,
      logicalCPUs: cpus().length,
    },
    browser: browser.version(),
    profile: test.info().project.name,
    cpuSlowdown: slowdown,
    ...setup,
    providerRequestsSent: 0,
    blockedRequests,
    cache:
      "Same map, sources, glyphs and icon warm for all runs; mirrored mode order",
    network:
      "All HTTP intercepted; synthetic GeoJSON, empty basemap, locally rasterised fonts",
    limitations:
      "rAF intervals/render events are proxies, not GPU presentation times. This isolates label overhead; not a real-basemap, cold-load or physical-phone acceptance result.",
    runs,
  };
  writeFileSync(
    `artifacts/reading-label-performance-${baseline ? "control" : "compact"}-${test.info().project.name}.json`,
    JSON.stringify(evidence, null, 2),
  );
  console.log(JSON.stringify({ profile: evidence.profile, runs }));
  await page.evaluate(() => window.readingMap.remove());
});
