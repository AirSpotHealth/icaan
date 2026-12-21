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
  dailySeries,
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
  const [custom, setCustom] = useState<{ start: number; end: number } | null>(
    null,
  );
  const range = custom ?? historyWindow(observedAt, days);
  const daily = range.end - range.start > 31 * 86400000;
  const { start, end } = range;
  const queryKey = `${id}:${range.start}:${range.end}:${days}:${attempt}`;
  const requestKey = `${queryKey}:${observedAt}:${revision}`;
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      let cursor = start;
      const rows: HourlyReading[] = [];
      while (cursor < end) {
        const { data, error, response } = await api.GET(
          "/api/v1/venues/{id}/history",
          {
            params: {
              path: { id },
              query: {
                from: new Date(cursor).toISOString(),
                to: new Date(end).toISOString(),
              },
            },
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        if (error || !data) throw Error("History unavailable");
        rows.push(...data);
        const next = response.headers.get("X-Next-Cursor");
        if (!next) break;
        const time = Date.parse(next);
        if (!(time > cursor && time < end))
          throw Error("Invalid history cursor");
        cursor = time;
      }
      setData(rows);
      setResultKey(queryKey);
      setStatus("ready");
    }
    load().catch(() => {
      if (!controller.signal.aborted) {
        setResultKey(queryKey);
        setStatus("error");
      }
    });
    return () => controller.abort();
  }, [id, start, end, requestKey, queryKey]);
  const hourly = historySeries(data, metric);
  const series = daily ? dailySeries(hourly) : hourly;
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
              aria-pressed={!custom && days === value}
              onClick={() => {
                setCustom(null);
                setDays(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <details className="history-custom">
        <summary>Custom dates {custom ? "· active" : ""}</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const from = form.elements.namedItem("from") as HTMLInputElement;
            const to = form.elements.namedItem("to") as HTMLInputElement;
            to.setCustomValidity(
              to.valueAsNumber < from.valueAsNumber
                ? "Choose an end date on or after the start date."
                : "",
            );
            if (form.reportValidity())
              setCustom({
                start: from.valueAsNumber,
                end: to.valueAsNumber + 86400000,
              });
          }}
          onInput={(e) => {
            (
              e.currentTarget.elements.namedItem("to") as HTMLInputElement
            ).setCustomValidity("");
          }}
        >
          <label>
            From (UTC)
            <input
              type="date"
              name="from"
              required
              min="0001-01-01"
              max="9999-12-30"
              defaultValue={new Date(start).toISOString().slice(0, 10)}
            />
          </label>
          <label>
            Through (UTC)
            <input
              type="date"
              name="to"
              required
              min="0001-01-01"
              max="9999-12-30"
              defaultValue={new Date(end - 1).toISOString().slice(0, 10)}
            />
          </label>
          <button className="button" type="submit">
            Apply dates
          </button>
        </form>
      </details>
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
        {daily ? "Daily" : "Hourly"} averages · {unit} ·{" "}
        {custom ? "custom dates in UTC" : "ending at the latest reading"}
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
              {daily
                ? series.length === 1
                  ? "day"
                  : "days"
                : series.length === 1
                  ? "hour"
                  : "hours"}
            </span>
          </div>
          <HistoryChart
            key={`chart:${queryKey}:${metric}`}
            daily={daily}
            data={series}
            range={range}
            metric={metric}
          />
          <p className="history-caption">
            {new Date(range.start).toLocaleDateString("en-GB", {
              timeZone: "UTC",
            })}{" "}
            –{" "}
            {new Date(range.end - (custom ? 1 : 0)).toLocaleDateString(
              "en-GB",
              {
                timeZone: "UTC",
              },
            )}{" "}
            · UTC. Gaps mean no readings for those {daily ? "days" : "hours"}.
          </p>
          <HistoryTable
            key={`table:${queryKey}:${metric}`}
            daily={daily}
            data={series}
            metric={metric}
          />
        </>
      )}
    </section>
  );
}
