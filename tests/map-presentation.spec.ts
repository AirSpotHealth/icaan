import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import type { Map as GLMap } from "mapbox-gl";
import {
  aggregateLabels,
  refineBasemap,
} from "../apps/web/lib/map-presentation";

declare global {
  interface Window {
    presentationMap: GLMap;
    mapboxgl: typeof import("mapbox-gl");
    refineFixtureBasemap: typeof refineBasemap;
    fixtureAggregateLabels: typeof aggregateLabels;
    presentationErrors: string[];
  }
}

// Minimal, labelled MVT fixture. It never enters a database or the application.
function varint(value: number): Buffer {
  const bytes: number[] = [];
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
function layer(name: string, coordinate: number) {
  const feature = Buffer.concat([
    uint(1, 1),
    bytes(2, Buffer.from([0, 0, 1, 1])),
    uint(3, 1),
    bytes(
      4,
      Buffer.concat([
        varint(9),
        varint(coordinate * 2),
        varint(coordinate * 2),
      ]),
    ),
  ]);
  return bytes(
    3,
    Buffer.concat([
      uint(15, 2),
      string(1, name),
      bytes(2, feature),
      string(3, "count"),
      string(3, "name"),
      bytes(4, uint(5, 12)),
      bytes(4, string(1, "Isolated ordinary place")),
      uint(5, 4096),
    ]),
  );
}

test("real renderer shows location counts and reveals ordinary places only at close zoom", async ({
  page,
}) => {
  // Use the installed SDK and locally rasterised fonts. Every network request
  // is intercepted; neither a provider style nor remote glyphs are fetched.
  const tile = Buffer.concat([layer("venues", 3072), layer("poi_label", 1024)]);
  await page.route("**/*", (route) => {
    if (route.request().url() === "http://localhost:3000/__offline_map_fixture")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><html><body></body></html>",
      });
    if (route.request().url().startsWith("https://fixture.invalid/tiles/"))
      return route.fulfill({
        contentType: "application/vnd.mapbox-vector-tile",
        body: tile,
      });
    return route.abort();
  });
  await page.goto("http://localhost:3000/__offline_map_fixture");
  await page.setContent(
    '<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:12px sans-serif}#fixture-map{height:calc(100vh - 30px)}p{height:30px;margin:0}</style><p>Isolated rendering fixture — no real venues</p><div id="fixture-map"></div>',
  );
  await page.addScriptTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.js"),
  });
  await page.addStyleTag({
    path: resolve("apps/web/node_modules/mapbox-gl/dist/mapbox-gl.css"),
  });
  await page.addScriptTag({
    content: `window.refineFixtureBasemap = ${refineBasemap.toString()}; window.fixtureAggregateLabels = ${JSON.stringify(aggregateLabels)};`,
  });
  await page.evaluate(async () => {
    window.presentationErrors = [];
    const map = new window.mapboxgl.Map({
      container: "fixture-map",
      accessToken:
        "pk.eyJ1IjoiaXNvbGF0ZWQtZml4dHVyZSIsImEiOiJmaXh0dXJlIn0.invalid",
      localFontFamily: "Arial",
      fadeDuration: 0,
      center: [0, 0],
      zoom: 13,
      attributionControl: false,
      style: {
        version: 8,
        glyphs: "https://fixture.invalid/fonts/{fontstack}/{range}.pbf",
        sources: {
          venues: {
            type: "vector",
            tiles: ["https://fixture.invalid/tiles/{z}/{x}/{y}.pbf"],
            maxzoom: 14,
          },
        },
        layers: [
          {
            id: "fixture-background",
            type: "background",
            paint: { "background-color": "#e8f1f3" },
          },
          {
            id: "fixture-pois",
            type: "symbol",
            source: "venues",
            "source-layer": "poi_label",
            minzoom: 12,
            layout: {
              "text-field": ["get", "name"],
              "text-size": 12,
              "text-allow-overlap": true,
            },
          },
          {
            id: "fixture-groups",
            type: "circle",
            source: "venues",
            "source-layer": "venues",
            paint: { "circle-color": "#176457", "circle-radius": 14 },
          },
        ],
      },
    });
    window.presentationMap = map;
    map.on("error", (event) =>
      window.presentationErrors.push(event.error.message),
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              JSON.stringify({
                stage: "initial load",
                loaded: map.loaded(),
                style: map.isStyleLoaded(),
                tiles: map.areTilesLoaded(),
                errors: window.presentationErrors,
              }),
            ),
          ),
        5000,
      );
      map.once("load", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    window.refineFixtureBasemap(map);
    map.addLayer(window.fixtureAggregateLabels);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              JSON.stringify({
                stage: "styled idle",
                loaded: map.loaded(),
                style: map.isStyleLoaded(),
                tiles: map.areTilesLoaded(),
                errors: window.presentationErrors,
              }),
            ),
          ),
        5000,
      );
      map.once("idle", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
  const overview = await page.evaluate(() => ({
    groups: window.presentationMap
      .queryRenderedFeatures({ layers: ["location-counts"] })
      .map((feature) => feature.properties?.count),
    places: window.presentationMap.queryRenderedFeatures({
      layers: ["fixture-pois"],
    }).length,
  }));
  expect(overview.groups.length).toBeGreaterThan(0);
  expect(overview.groups.every((count) => count === 12)).toBe(true);
  expect(overview.places).toBe(0);
  await page.evaluate(async () => {
    window.presentationMap.jumpTo({ zoom: 14 });
    await new Promise<void>((resolve) =>
      window.presentationMap.once("idle", () => resolve()),
    );
  });
  expect(
    await page.evaluate(
      () =>
        window.presentationMap.queryRenderedFeatures({
          layers: ["fixture-pois"],
        }).length,
    ),
  ).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.presentationErrors)).toEqual([]);
  await page.screenshot({
    path: `artifacts/map-presentation-fixture-${test.info().project.name}.png`,
  });
  await page.evaluate(() => window.presentationMap.remove());
});
