import { describe, expect, it } from "vitest";
import { locationCSV } from "./location-export";
import type { Point } from "./api";
const point: Point = {
  id: "fixture",
  name: 'Cafe "A", Sydney',
  address: "First line\nSecond line",
  latitude: -33.8,
  longitude: 151.2,
  co2: 812.5,
  observedAt: "2026-11-04T01:02:03Z",
  revision: 1,
};
describe("public location export", () => {
  it("preserves precision, UTC timestamps, Unicode and quoted multiline text", () => {
    const csv = locationCSV([
      point,
      { ...point, id: "second", name: "Café 東京", co2: 0 },
    ]);
    expect(csv.startsWith('\uFEFF"Location ID"')).toBe(true);
    expect(csv).toContain(
      '"Cafe ""A"", Sydney","First line\nSecond line",-33.8,151.2,812.5,"2026-11-04T01:02:03Z"\r\n',
    );
    expect(csv).toContain('"Café 東京"');
    expect(csv).toContain(",151.2,0,");
  });
  it.each([
    "=1+1",
    "+SUM(A1)",
    "-1+2",
    "@SUM(A1)",
    "  =1+1",
    "\t=1+1",
    "\r=1+1",
    "\n=1+1",
  ])("neutralises formula-like text: %j", (value) => {
    expect(locationCSV([{ ...point, name: value }])).toContain(`"'${value}"`);
  });
  it("does not add records or truncate an already bounded snapshot", () => {
    const points = Array.from({ length: 30 }, (_, index) => ({
      ...point,
      id: `id-${index}`,
      address: "",
      name: `Place ${index}`,
    }));
    const lines = locationCSV(points).trimEnd().split("\r\n");
    expect(lines).toHaveLength(31);
    expect(lines.at(-1)).toContain('"id-29","Place 29"');
    expect(locationCSV([]).split("\r\n")).toHaveLength(2);
  });
});

it("exports selected units, negative values and zero without substituting CO2 for missing data", () => {
  const csv = locationCSV([{ ...point, value: -3.5 }], "temperature");
  expect(csv).toContain('"Temperature (°C)"');
  expect(csv).toContain(",151.2,-3.5,");
  expect(locationCSV([{ ...point, value: 0 }], "humidity")).toContain(
    ",151.2,0,",
  );
  expect(locationCSV([point], "humidity")).toContain(',151.2,"",');
});
