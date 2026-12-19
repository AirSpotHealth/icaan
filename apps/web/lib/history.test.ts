import { describe, it, expect } from "vitest";
import {
  historySegments,
  historyWindow,
  historySummary,
  nearestReading,
} from "./history";

describe("historical evidence presentation", () => {
  it("does not draw a line across a missing hour or discard isolated readings", () => {
    const data = [0, 1, 4, 7, 8].map((hour) => ({
      time: `2026-11-03T${String(hour).padStart(2, "0")}:00:00Z`,
      co2: 700,
      count: 1,
    }));
    expect(historySegments(data).map((segment) => segment.length)).toEqual([
      2, 1, 2,
    ]);
    expect(historySegments(data).flat()).toEqual(data);
  });
  it("uses complete UTC hours across daylight-saving changes", () => {
    const range = historyWindow("2026-10-04T03:15:00+11:00");
    expect(new Date(range.end).toISOString()).toBe("2026-10-03T17:00:00.000Z");
    expect(range.end - range.start).toBe(7 * 86400000);
  });
  it("keeps each period bounded and anchored to the latest observation", () => {
    for (const days of [1, 7, 30] as const) {
      const range = historyWindow("2020-12-31T23:59:00Z", days);
      expect(new Date(range.end).toISOString()).toBe(
        "2021-01-01T00:00:00.000Z",
      );
      expect(range.end - range.start).toBe(days * 86400000);
    }
  });
  it("weights hourly averages by real sample counts, preserving zeros and gaps", () => {
    const rows = [
      { time: "2026-11-04T00:00:00Z", co2: 0, count: 10 },
      { time: "2026-11-04T03:00:00Z", co2: 1000, count: 1 },
    ];
    expect(
      historySummary(rows.map((row) => ({ value: row.co2, count: row.count }))),
    ).toEqual({ count: 11, average: 1000 / 11 });
    expect(historySummary([])).toEqual({ count: 0, average: null });
    expect(nearestReading(rows, Date.parse("2026-11-04T02:00:00Z"))).toBe(1);
    expect(nearestReading(rows, Date.parse("2026-11-03T00:00:00Z"))).toBe(0);
  });
});
