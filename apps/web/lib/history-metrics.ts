import type { HourlyReading } from "./history";

export const historyMetrics = {
  co2: { label: "CO₂", unit: "ppm", digits: 0 },
  temperature: { label: "Temperature", unit: "°C", digits: 1 },
  humidity: { label: "Humidity", unit: "%", digits: 1 },
  pm25: { label: "PM₂.₅", unit: "µg/m³", digits: 1 },
} as const;
export type HistoryMetric = keyof typeof historyMetrics;
export type ChartReading = { time: string; value: number; count: number };

export function historySeries(
  rows: HourlyReading[],
  metric: HistoryMetric,
): ChartReading[] {
  return rows.flatMap((row) => {
    const value = row[metric];
    const count = metric === "co2" ? row.count : row[`${metric}Count`];
    return value !== undefined && count !== undefined && count > 0
      ? [{ time: row.time, value, count }]
      : [];
  });
}
export function formatMeasurement(value: number, metric: HistoryMetric) {
  return value.toLocaleString("en-GB", {
    maximumFractionDigits: historyMetrics[metric].digits,
  });
}

export function historyScale(rows: ChartReading[], metric: HistoryMetric) {
  if (metric === "humidity") return [0, 50, 100];
  if (metric === "co2") {
    const max =
      Math.ceil(Math.max(1000, ...rows.map((p) => p.value)) / 500) * 500;
    return [0, max / 2, max];
  }
  const values = rows.map((row) => row.value);
  const low = metric === "temperature" ? Math.min(0, ...values) : 0;
  const high = Math.max(10, ...values);
  const rough = (high - low) / 2;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].find((step) => step * magnitude >= rough)! * magnitude;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  return [min, (min + max) / 2, max];
}

export function dailySeries(rows: ChartReading[]): ChartReading[] {
  const days = new Map<string, { total: number; count: number }>();
  for (const row of rows) {
    const time = new Date(row.time).toISOString().slice(0, 10) + "T00:00:00Z";
    const day = days.get(time) ?? { total: 0, count: 0 };
    day.total += row.value * row.count;
    day.count += row.count;
    days.set(time, day);
  }
  return Array.from(days, ([time, day]) => ({
    time,
    count: day.count,
    value: day.total / day.count,
  }));
}
