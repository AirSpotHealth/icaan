import { expect, test } from "vitest";
import { pinImageExpression, readingLabelCandidates } from "./map-reading-labels";

test("dense live updates select one stable label per cell without altering readings", () => {
  const points = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i).padStart(4, "0"),
    latitude: -33.881,
    longitude: 151.201,
    co2: i,
  }));
  const original = structuredClone(points);
  expect([...readingLabelCandidates(points, 15)]).toEqual(["0000"]);
  expect(readingLabelCandidates([...points].reverse(), 15)).toEqual(
    new Set(["0000"]),
  );
  expect(points).toEqual(original);
});

test("labels spread across cells, refine with zoom and handle world edges", () => {
  const points = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    latitude: -33.88 + (i % 20) * 0.0002,
    longitude: 151.2 + Math.floor(i / 20) * 0.0002,
  }));
  const city = readingLabelCandidates(points, 14);
  const street = readingLabelCandidates(points, 18);
  expect(city.size).toBeGreaterThan(1);
  expect(city.size).toBeLessThan(100);
  expect(street.size).toBeGreaterThan(city.size);
  expect(
    readingLabelCandidates(
      [
        { id: "east", longitude: 179.99, latitude: 90 },
        { id: "west", longitude: -179.99, latitude: -90 },
      ],
      20,
    ),
  ).toEqual(new Set(["east", "west"]));
  expect(readingLabelCandidates([], 15).size).toBe(0);
});

test("shows a neutral pin for an empty venue and retains zero readings", () => {
  expect(pinImageExpression("co2")).toEqual([
    "case",
    ["has", "co2"],
    expect.any(Array),
    "pin-neutral",
  ]);
});
