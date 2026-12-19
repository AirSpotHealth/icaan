import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import type { Map as GLMap } from "mapbox-gl";
import {
  readingBadgeImage,
  readingLabelCandidates,
  readingLabelLayers,
  setTiledReadingVisibility,
} from "../apps/web/lib/map-reading-labels";
import { aggregateLabels } from "../apps/web/lib/map-presentation";

declare global {
  interface Window {
    readingMap: GLMap;
    pickReadingLabels: typeof readingLabelCandidates;
    makeReadingBadge: typeof readingBadgeImage;
    readingLayers: ReturnType<typeof readingLabelLayers>;
    hideTiledReadings: typeof setTiledReadingVisibility;
    readingErrors: string[];
  }
}
function varint(value: number): Buffer {
  const bytes = [];
  while (value > 127) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return Buffer.from([...bytes, value]);
}
const uint = (field: number, value: number) =>
  Buffer.concat([varint(field << 3), varint(value)]);
const bytes = (field: number, value: Buffer) =>
  Buffer.concat([varint((field << 3) | 2), varint(value.length), value]);
const string = (field: number, value: string) =>
  bytes(field, Buffer.from(value));
const features = [
  { id: "group", count: 12, co2: 900, x: 1024, y: 1024 },
  { id: "zero", count: 1, co2: 0, x: 3072, y: 3072 },
  { id: "maximum", count: 1, co2: 100000, x: 3584, y: 2048 },
];
const tile = bytes(
  3,
  Buffer.concat([
    uint(15, 2),
    string(1, "venues"),
    ...features.map((feature, i) =>
      bytes(
        2,
        Buffer.concat([
          uint(1, i + 1),
          bytes(
            2,
            Buffer.from([
              0,
              i * 4,
              1,
              i * 4 + 1,
              2,
              i * 4 + 2,
              3,
              i * 4 + 3,
              ...(feature.id === "zero" ? [4, features.length * 4] : []),
            ]),
          ),
          uint(3, 1),
          bytes(
            4,
            Buffer.concat([
              varint(9),
              varint(feature.x * 2),
              varint(feature.y * 2),
            ]),
          ),
        ]),
      ),
    ),
    string(3, "id"),
    string(3, "count"),
    string(3, "co2"),
    string(3, "label_candidate"),
    string(3, "observed_epoch"),
    ...features.flatMap((feature) => [
      bytes(4, string(1, feature.id)),
      bytes(4, uint(5, feature.count)),
      bytes(4, uint(5, feature.co2)),
      bytes(4, uint(7, feature.count === 1 ? 1 : 0)),
    ]),
    bytes(4, uint(5, 1793490720)),
    uint(5, 4096),
  ]),
);

test("GPU reading labels distinguish counts, preserve zero, and suppress stale tile values beneath live updates", async ({
  page,
}) => {
  let withdrawn = false;
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === "http://localhost:3000/__reading_labels")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:12px sans-serif}p{margin:0;height:30px}#map{height:calc(100dvh - 30px)}</style><p>Isolated reading-label fixture — no real observations</p><div id="map"></div>',
      });
    if (url.startsWith("https://fixture.invalid/tiles/"))
      return route.fulfill({
        contentType: "application/vnd.mapbox-vector-tile",
        body: withdrawn ? Buffer.alloc(0) : tile,
      });
    external.push(url);
    return route.abort();
  });
  await page.goto("http://localhost:3000/__reading_labels");
  await page.addScriptTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.js"),
  });
  await page.addStyleTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.css"),
  });
  await page.addScriptTag({
    content: `window.makeReadingBadge=${readingBadgeImage.toString()};window.readingLayers=${JSON.stringify(readingLabelLayers("co2", "ppm", 0, 1793491200))};window.hideTiledReadings=${setTiledReadingVisibility.toString()};`,
  });
  await page.evaluate(async (aggregate) => {
    window.readingErrors = [];
    const map = new window.mapboxgl.Map({
      container: "map",
      accessToken:
        "pk.eyJ1IjoiaXNvbGF0ZWQtZml4dHVyZSIsImEiOiJmaXh0dXJlIn0.invalid",
      localFontFamily: "Arial",
      fadeDuration: 0,
      center: [0, 0],
      zoom: 13.5,
      attributionControl: false,
      style: {
        version: 8,
        glyphs: "https://fixture.invalid/fonts/{fontstack}/{range}.pbf",
        sources: {
          venues: {
            type: "vector",
            tiles: ["https://fixture.invalid/tiles/{z}/{x}/{y}.pbf"],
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
            paint: { "background-color": "#eef2ef" },
          },
          {
            id: "points",
            type: "circle",
            source: "venues",
            "source-layer": "venues",
            paint: {
              "circle-color": "#263f43",
              "circle-radius": ["case", [">", ["get", "count"], 1], 16, 6],
            },
          },
          {
            id: "live-points",
            type: "circle",
            source: "live",
            paint: { "circle-color": "#263f43", "circle-radius": 7 },
          },
        ],
      },
    });
    window.readingMap = map;
    map.on("error", (e) => window.readingErrors.push(e.error.message));
    await new Promise<void>((resolve) => map.once("load", () => resolve()));
    map.addLayer(aggregate);
    map.addImage("reading-badge", window.makeReadingBadge()!, {
      pixelRatio: 2,
      stretchX: [[24, 104]],
      stretchY: [[24, 40]],
    });
    for (const layer of window.readingLayers) map.addLayer(layer);
    await new Promise<void>((resolve) => map.once("idle", () => resolve()));
  }, aggregateLabels);
  expect(await page.evaluate(() => window.readingErrors)).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        window.readingMap.queryRenderedFeatures({ layers: ["reading-values"] })
          .length,
    ),
  ).toBe(0);
  expect(
    await page.evaluate(() =>
      window.readingMap
        .queryRenderedFeatures({ layers: ["location-counts"] })
        .every((f) => f.properties?.count === 12),
    ),
  ).toBe(true);
  await page.evaluate(async () => {
    window.readingMap.jumpTo({ zoom: 14.5 });
    await new Promise<void>((resolve) =>
      window.readingMap.once("idle", () => resolve()),
    );
  });
  const rendered = await page.evaluate(() =>
    window.readingMap
      .queryRenderedFeatures({ layers: ["reading-values"] })
      .map((f) => f.properties),
  );
  expect(rendered.some((p) => p?.co2 === 0)).toBe(true);
  expect(rendered.some((p) => p?.co2 === 100000)).toBe(true);
  expect(rendered.every((p) => p?.count === 1)).toBe(true);
  await page.screenshot({
    path: `artifacts/reading-labels-${test.info().project.name}.png`,
  });
  await page.evaluate(async () => {
    const map = window.readingMap;
    const point = map
      .queryRenderedFeatures({ layers: ["reading-values"] })
      .find((f) => f.properties?.id === "zero")!;
    window.hideTiledReadings(map, ["zero"]);
    (map.getSource("live") as import("mapbox-gl").GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { id: "zero", co2: 1234, label_candidate: true },
          geometry: point.geometry,
        },
      ],
    });
    await new Promise<void>((resolve) => map.once("idle", () => resolve()));
  });
  const visible = () =>
    page.evaluate(() => ({
      tile: window.readingMap
        .queryRenderedFeatures({ layers: ["reading-values"] })
        .filter((f) => f.properties?.id === "zero").length,
      live: window.readingMap
        .queryRenderedFeatures({ layers: ["live-reading-values"] })
        .map((f) => f.properties?.co2),
    }));
  await expect.poll(visible).toEqual({ tile: 0, live: [1234] });
  // A late tile reload containing the old zero cannot repaint its old value.
  await page.evaluate(async () => {
    const map = window.readingMap;
    (map.getSource("venues") as import("mapbox-gl").VectorTileSource).setTiles([
      "https://fixture.invalid/tiles/{z}/{x}/{y}.pbf?late=1",
    ]);
    await new Promise<void>((resolve) => map.once("idle", () => resolve()));
  });
  expect(await visible()).toEqual({ tile: 0, live: [1234] });
  // Switching metric hides old tile points, labels AND counts immediately.
  await page.evaluate(
    async (layers) => {
      const map = window.readingMap;
      const point = map.queryRenderedFeatures({
        layers: ["live-reading-values"],
      })[0];
      for (const layer of layers)
        map.setLayoutProperty(
          layer.id,
          "text-field",
          layer.layout!["text-field"],
        );
      window.hideTiledReadings(map, [], "temperature");
      (map.getSource("live") as import("mapbox-gl").GeoJSONSource).setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              id: "zero",
              co2: 0,
              value: -3.5,
              label_candidate: true,
            },
            geometry: point.geometry,
          },
        ],
      });
      await new Promise<void>((resolve) => map.once("idle", () => resolve()));
    },
    readingLabelLayers("temperature", "°C", 1),
  );
  expect(
    await page.evaluate(
      () =>
        window.readingMap.queryRenderedFeatures({
          layers: ["points", "reading-values", "location-counts"],
        }).length,
    ),
  ).toBe(0);
  expect(
    await page.evaluate(() =>
      window.readingMap
        .queryRenderedFeatures({ layers: ["live-reading-values"] })
        .map((f) => f.properties?.value),
    ),
  ).toEqual([-3.5]);
  await page.screenshot({
    path: `artifacts/map-temperature-label-${test.info().project.name}.png`,
  });
  withdrawn = true;
  await page.evaluate(async () => {
    const map = window.readingMap;
    (map.getSource("live") as import("mapbox-gl").GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [],
    });
    (map.getSource("venues") as import("mapbox-gl").VectorTileSource).setTiles([
      "https://fixture.invalid/tiles/{z}/{x}/{y}.pbf?withdrawn=1",
    ]);
    window.hideTiledReadings(map, []);
    await new Promise<void>((resolve) => map.once("idle", () => resolve()));
  });
  expect(await visible()).toEqual({ tile: 0, live: [] });
  expect(await page.evaluate(() => window.readingErrors)).toEqual([]);
  // SDK telemetry is expected but aborted above; no style/font/search fetch is allowed.
  expect(
    external.every((url) =>
      /mapbox\.com\/(events\/v2|map-sessions\/v1)/.test(url),
    ),
  ).toBe(true);
  expect(await page.locator(".mapboxgl-marker").count()).toBe(0);
  await page.evaluate(() => window.readingMap.remove());
});
