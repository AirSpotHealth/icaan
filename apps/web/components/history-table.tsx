"use client";
import { useState } from "react";
import {
  formatMeasurement,
  historyMetrics,
  type ChartReading,
  type HistoryMetric,
} from "@/lib/history-metrics";

export function HistoryTable({
  data,
  metric,
  daily = false,
}: {
  data: ChartReading[];
  metric: HistoryMetric;
  daily?: boolean;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const { label, unit } = historyMetrics[metric];
  return (
    <details
      className="history-table"
      onToggle={(event) => setTableOpen(event.currentTarget.open)}
    >
      <summary>View measurements as a table</summary>
      {tableOpen && (
        <div
          className="history-table-scroll"
          tabIndex={0}
          role="region"
          aria-label={
            daily ? "Daily measurements table" : "Hourly measurements table"
          }
        >
          <table>
            <caption>
              {daily ? "Daily" : "Hourly"} averages, not individual sensor
              samples
            </caption>
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">
                  {label} ({unit})
                </th>
                <th scope="col">Samples</th>
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.time}>
                  <td>
                    <time dateTime={p.time}>
                      {new Date(p.time).toLocaleString("en-GB", {
                        timeZone: "UTC",
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </td>
                  <td>{formatMeasurement(p.value, metric)}</td>
                  <td>{p.count.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
