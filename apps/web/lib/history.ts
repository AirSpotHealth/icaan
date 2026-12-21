import type { components } from "./api.generated";
export type HourlyReading = components["schemas"]["HistoryPoint"];
export type HistoryDays = 1 | 7 | 30;

/** Split at missing hours so the chart never invents continuous evidence. */
export function historySegments<T extends { time: string }>(
  readings: T[],
  interval = 3600000,
) {
  const segments: T[][] = [];
  for (const reading of readings) {
    const previous = segments.at(-1)?.at(-1);
    if (
      !previous ||
      Date.parse(reading.time) - Date.parse(previous.time) > interval
    ) {
      segments.push([reading]);
    } else {
      segments[segments.length - 1].push(reading);
    }
  }
  return segments;
}

export function historyWindow(observedAt: string, days: HistoryDays = 7) {
  const end = Math.floor(Date.parse(observedAt) / 3600000) * 3600000 + 3600000;
  return { start: end - days * 86400000, end };
}

export function historySummary(readings: { value: number; count: number }[]) {
  const count = readings.reduce((sum, reading) => sum + reading.count, 0);
  return {
    count,
    average: count
      ? readings.reduce(
          (sum, reading) => sum + reading.value * reading.count,
          0,
        ) / count
      : null,
  };
}

export function nearestReading(readings: { time: string }[], time: number) {
  let best = 0;
  for (let index = 1; index < readings.length; index++) {
    if (
      Math.abs(Date.parse(readings[index].time) - time) <
      Math.abs(Date.parse(readings[best].time) - time)
    )
      best = index;
  }
  return best;
}
