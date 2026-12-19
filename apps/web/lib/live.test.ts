import { describe, expect, it } from "vitest";
import { affectsViewport } from "./live";
import type { LiveMessage, Point } from "./api";

const delta: LiveMessage = {
  type: "delta",
  revision: 12,
  points: [],
  count: 4,
  resync: false,
};
describe("viewport live work", () => {
  it("skips only empty deltas with no count change", () => {
    expect(affectsViewport(delta, 4)).toBe(false);
    expect(affectsViewport({ ...delta, count: undefined }, 4)).toBe(false);
    expect(affectsViewport(delta)).toBe(true);
    expect(affectsViewport({ ...delta, count: 0 }, 4)).toBe(true);
  });
  it("always refreshes reconnect snapshots and withdrawal/filter resyncs", () => {
    expect(affectsViewport({ ...delta, type: "snapshot" }, 4)).toBe(true);
    expect(affectsViewport({ ...delta, resync: true }, 4)).toBe(true);
  });
  it("refreshes a changed reading even when the count stays the same", () => {
    const point: Point = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Isolated test point",
      address: "",
      longitude: 0,
      latitude: 0,
      co2: 800,
      revision: 12,
      observedAt: "2026-11-04T00:00:00Z",
    };
    expect(affectsViewport({ ...delta, points: [point] }, 4)).toBe(true);
  });
});
