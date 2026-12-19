import { expect, it } from "vitest";
import { historySegments, historySummary } from "./history";
import {
  historySeries,
  historyScale,
  formatMeasurement,
} from "./history-metrics";

it("weights each metric independently, retaining zero and gaps", () => {
  const data = [
    {
      time: "2026-11-03T01:00:00Z",
      co2: 800,
      count: 60,
      temperature: -5,
      temperatureCount: 2,
      humidity: 0,
      humidityCount: 1,
    },
    { time: "2026-11-03T02:00:00Z", co2: 800, count: 60 },
    {
      time: "2026-11-03T03:00:00Z",
      co2: 800,
      count: 60,
      temperature: 10,
      temperatureCount: 1,
    },
  ];
  const temperatures = historySeries(data, "temperature");
  expect(historySummary(temperatures)).toEqual({ count: 3, average: 0 });
  expect(
    historySegments(temperatures).map((segment) => segment.length),
  ).toEqual([1, 1]);
  expect(historySeries(data, "humidity")).toEqual([
    { time: data[0].time, value: 0, count: 1 },
  ]);
  expect(historySeries(data, "pm25")).toEqual([]);
  expect(historySummary(historySeries(data, "co2"))).toEqual({
    count: 180,
    average: 800,
  });
});

it("keeps negative temperatures and zero-only observations within labelled scales", () => {
  for (const metric of ["co2", "temperature", "humidity", "pm25"] as const) {
    const values =
      metric === "temperature"
        ? [-100, -5, 0, 150]
        : [0, metric === "humidity" ? 100 : 100000];
    const scale = historyScale(
      values.map((value) => ({ value, time: "", count: 1 })),
      metric,
    );
    expect(scale[0]).toBeLessThanOrEqual(Math.min(...values));
    expect(scale[2]).toBeGreaterThanOrEqual(Math.max(...values));
    expect(scale[2]).toBeGreaterThan(scale[0]);
    expect(
      historyScale([{ time: "", value: 0, count: 1 }], metric)[2],
    ).toBeGreaterThan(0);
  }
  expect(formatMeasurement(-5.25, "temperature")).toBe("-5.3");
  expect(formatMeasurement(0, "pm25")).toBe("0");
});
