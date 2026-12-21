import { historyMetrics, type HistoryMetric } from "./history-metrics";
import type { Point } from "./api";

function cell(value: string | number): string {
  if (typeof value === "number") return String(value);
  // Quoting protects CSV structure; prefixing protects spreadsheet formulas.
  const text = /^[\t\r\n]|^\s*[=+\-@]/u.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

/** Only the already-authorised public snapshot, including all loaded pages. */
export function locationCSV(
  points: readonly Point[],
  metric: HistoryMetric = "co2",
): string {
  const rows: (string | number)[][] = [
    [
      "Location ID",
      "Name",
      "Address",
      "Latitude",
      "Longitude",
      metric === "co2"
        ? "CO2 (ppm)"
        : `${historyMetrics[metric].label} (${historyMetrics[metric].unit})`,
      "Observed at (UTC)",
    ],
    ...points.map((point) => [
      point.id,
      point.name,
      point.address,
      point.latitude,
      point.longitude,
      metric === "co2" ? (point.co2 ?? "") : (point.value ?? ""),
      point.observedAt ?? "",
    ]),
  ];
  return (
    "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n"
  );
}

export function downloadLocations(
  points: readonly Point[],
  metric: HistoryMetric = "co2",
) {
  const url = URL.createObjectURL(
    new Blob([locationCSV(points, metric)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `icaan-locations-${new Date().toISOString().slice(0, 10)}.csv`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
