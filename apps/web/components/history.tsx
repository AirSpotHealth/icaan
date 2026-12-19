"use client";
import { useEffect, useId, useState } from "react";
import { api } from "@/lib/api";
import {
  historySummary,
  historyWindow,
  type HistoryDays,
  type HourlyReading,
} from "@/lib/history";
import {
  historyMetrics,
  historySeries,
  formatMeasurement,
  type HistoryMetric,
} from "@/lib/history-metrics";
import { HistoryTable } from "./history-table";
import { HistoryChart } from "./history-chart";

export function History({
  id,
  observedAt,
  revision = 0,
  initialMetric = "co2",
}: {
  id: string;
  observedAt: string;
  revision?: number;
  initialMetric?: HistoryMetric;
}) {
  const metricId = useId();
  const [metric, setMetric] = useState<HistoryMetric>(initialMetric);
  const { label, unit } = historyMetrics[metric];
  const [days, setDays] = useState<HistoryDays>(7);
  const [data, setData] = useState<HourlyReading[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const [resultKey, setResultKey] = useState("");
  const range = historyWindow(observedAt, days);
  const queryKey = `${id}:${range.start}:${range.end}:${days}:${attempt}`;
  const requestKey = `${queryKey}:${observedAt}:${revision}`;
  useEffect(() => {
    const controller = new AbortController();
    const range = historyWindow(observedAt, days);
    api
      .GET("/api/v1/venues/{id}/history", {
        params: {
          path: { id },
          query: {
            from: new Date(range.start).toISOString(),
            to: new Date(range.end).toISOString(),
          },
        },
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (error || !data) throw Error("History unavailable");
        setData(data);
        setResultKey(queryKey);
        setStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResultKey(queryKey);
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, [id, observedAt, days, attempt, requestKey, queryKey]);
  const series = historySeries(data, metric);
  const summary = historySummary(series);
  return (
    <section className="history" aria-label="Reading history">
      <div className="history-heading">
        <h2>{label} history</h2>
        <div
          className="history-period"
          role="group"
          aria-label="History period"
        >
          {(
            [
              [1, "24 hours"],
              [7, "7 days"],
              [30, "30 days"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={days === value}
              onClick={() => setDays(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="history-measurement">
        <label htmlFor={metricId}>Measurement</label>
        <select
          id={metricId}
          value={metric}
          onChange={(event) => setMetric(event.target.value as HistoryMetric)}
        >
          {Object.entries(historyMetrics).map(([value, item]) => (
            <option key={value} value={value}>
              {item.label} · {item.unit}
            </option>
          ))}
        </select>
      </div>
      <p className="history-caption">
        Hourly averages · {unit} · ending at the latest reading
      </p>
      {status === "loading" || resultKey !== queryKey ? (
        <p role="status">Loading history…</p>
      ) : status === "error" ? (
        <div role="alert">
          <p>History could not be loaded.</p>
          <button
            className="text-button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : series.length === 0 ? (
        <p role="status">
          {metric === "co2"
            ? "No readings in this period."
            : `No ${metric === "pm25" ? label : label.toLowerCase()} measurements in this period.`}
        </p>
      ) : (
        <>
          <div className="history-summary">
            <span>
              <strong>
                {formatMeasurement(summary.average!, metric)} {unit}
              </strong>{" "}
              average
            </span>
            <span>
              {summary.count.toLocaleString()}{" "}
              {summary.count === 1 ? "sample" : "samples"} across{" "}
              {series.length.toLocaleString()}{" "}
              {series.length === 1 ? "hour" : "hours"}
            </span>
          </div>
          <HistoryChart
            key={`chart:${queryKey}:${metric}`}
            data={series}
            range={range}
            metric={metric}
          />
          <p className="history-caption">
            {new Date(range.start).toLocaleDateString("en-GB", {
              timeZone: "UTC",
            })}{" "}
            –{" "}
            {new Date(range.end).toLocaleDateString("en-GB", {
              timeZone: "UTC",
            })}{" "}
            · UTC. Gaps mean no readings for those hours.
          </p>
          <HistoryTable
            key={`table:${queryKey}:${metric}`}
            data={series}
            metric={metric}
          />
        </>
      )}
    </section>
  );
}
