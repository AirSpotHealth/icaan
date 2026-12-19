import { describe, it, expect } from "vitest";
import { normalLongitude, validLive } from "./api";
describe("map boundary validation", () => {
  it("wraps antimeridian coordinates", () => {
    expect(normalLongitude(190)).toBe(-170);
    expect(normalLongitude(-190)).toBe(170);
  });
  it("rejects malformed or unsafe live revisions", () => {
    expect(
      validLive({
        type: "delta",
        revision: Infinity,
        points: [],
        resync: false,
      }),
    ).toBe(false);
    expect(
      validLive({ type: "snapshot", revision: 2, points: [], resync: false }),
    ).toBe(true);
    expect(
      validLive({
        type: "delta",
        revision: 3,
        points: [{ latitude: 1000 }],
        resync: false,
      }),
    ).toBe(false);
  });
});
