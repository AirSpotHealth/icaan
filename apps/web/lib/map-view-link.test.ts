import { expect, test } from "vitest";
import { mapViewPath, parseMapView } from "./map-view-link";

const camera = {
  longitude: 151.20931,
  latitude: -33.86882,
  zoom: 13.25,
  bearing: -35,
  pitch: 24,
};
const filters = {
  co2Min: 0,
  co2Max: 1200,
  since: "2026-11-01T00:00:00.000Z",
  until: "2026-11-05T00:00:00.000Z",
};
const parse = (query: string) => parseMapView(new URLSearchParams(query));
const base = "view=1&lng=151.20931&lat=-33.86882&zoom=13.25";

test("public view links round trip the camera, zero and exclusive UTC filter boundaries", () => {
  const url = new URL(mapViewPath(camera, filters), "https://example.test");
  expect(parseMapView(url.searchParams)).toEqual({
    invalid: false,
    view: { camera, filters },
  });
  expect(url.pathname).toBe("/");
  expect(parse(base).view?.camera).toMatchObject({ bearing: 0, pitch: 0 });
  expect(parse("lng=1&lat=2&zoom=3&co2Min=9")).toEqual({ invalid: false });
});

test("world wraps and Mercator edges produce readable links", () => {
  for (const latitude of [-85.051129, 85.051129]) {
    const url = new URL(
      mapViewPath({ ...camera, longitude: 540.001, latitude }, {}),
      "https://example.test",
    );
    const result = parseMapView(url.searchParams);
    expect(result.invalid).toBe(false);
    expect(result.view?.camera.longitude).toBeCloseTo(-179.999, 5);
    expect(result.view?.camera.latitude).toBeCloseTo(latitude, 4);
  }
});

test("malformed, conflicting and duplicate settings fail together instead of silently changing a view", () => {
  for (const query of [
    "view=2",
    "view=1&lat=1&lng=2",
    `${base}&lat=1`,
    `${base}&view=1`,
    base.replace("13.25", "NaN"),
    base.replace("13.25", "23"),
    base.replace("151.20931", "Infinity"),
    base.replace("151.20931", "181"),
    base.replace("-33.86882", "90"),
    base.replace("-33.86882", ""),
    `${base}&co2Min=-1`,
    `${base}&co2Max=100001`,
    `${base}&co2Max=`,
    `${base}&co2Min=800&co2Max=700`,
    `${base}&co2Min=0&co2Min=1`,
    `${base}&bearing=181`,
    `${base}&pitch=86`,
    `${base}&pitch=-1`,
    `${base}&since=2026-02-30T00:00:00.000Z`,
    `${base}&since=2026-11-01T01:00:00.000Z`,
    `${base}&since=2026-11-02T00:00:00.000Z&until=2026-11-02T00:00:00.000Z`,
    `${base}&since=2026-11-03T00:00:00.000Z&until=2026-11-02T00:00:00.000Z`,
  ])
    expect(parse(query), query).toEqual({ invalid: true });
});

test("links carry only public map settings and cannot forward a destination or credentials", () => {
  const parsed = parse(
    `${base}&token=isolated-secret&returnTo=https://invalid.example&subject=private`,
  );
  const path = mapViewPath(parsed.view!.camera, parsed.view!.filters);
  expect(path).not.toMatch(/token|secret|returnTo|subject|invalid.example/);
  expect(path.startsWith("/?")).toBe(true);
});

test("measurement selection survives sharing and rejects ambiguous or unsupported metrics", () => {
  const url = new URL(
    mapViewPath(camera, { metric: "humidity" }),
    "https://example.test",
  );
  expect(parseMapView(url.searchParams).view?.filters.metric).toBe("humidity");
  expect(parse(base + "&metric=bad").invalid).toBe(true);
  expect(parse(base + "&metric=humidity&metric=co2").invalid).toBe(true);
});
