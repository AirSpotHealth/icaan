"use client";
import { useEffect, useState } from "react";
import type { components } from "@/lib/api.generated";
import { reasons } from "./reading-report";
import styles from "./reading-report.module.css";
type Report = components["schemas"]["ReadingReport"];
export function ReportInbox() {
  const [rows, setRows] = useState<Report[]>([]);
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  async function load(id?: string) {
    setBusy(true);
    try {
      if (id) {
        const res = await fetch("/api/review/reports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        if (!res.ok) throw Error();
      }
      const res = await fetch("/api/review/reports", { cache: "no-store" });
      if (!res.ok) throw Error();
      const list = await res.json();
      if (!Array.isArray(list)) throw Error();
      setRows(list);
      setProblem(false);
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  if (problem)
    return (
      <p role="alert">
        Couldn’t refresh reports.{" "}
        <button
          className={styles.trigger}
          disabled={busy}
          onClick={() => void load()}
        >
          Retry reports
        </button>
      </p>
    );
  if (!rows.length)
    return (
      <div className="review-empty">
        <h2>No open reports</h2>
        <button
          disabled={busy}
          className="text-button"
          onClick={() => void load()}
        >
          Refresh reports
        </button>
      </div>
    );
  return (
    <details className={styles.queue}>
      <summary>
        Reported readings ({rows.length}
        {rows.length === 50 ? "+" : ""})
      </summary>
      <p>Marking a report checked leaves the reading unchanged.</p>
      {rows.map((row) => (
        <article key={row.id}>
          <a href={"/venues/" + row.venueId}>{row.name}</a>
          <p>
            <strong>{reasons[row.reason]}</strong> ·{" "}
            {new Date(row.observedAt).toLocaleString()}{" "}
            {row.current ? "" : " · Superseded"}
          </p>
          <p>
            {[
              row.co2 == null ? "" : row.co2 + " ppm CO₂",
              row.temperature == null ? "" : row.temperature + " °C",
              row.humidity == null ? "" : row.humidity + "% RH",
              row.pm25 == null ? "" : row.pm25 + " µg/m³ PM₂.₅",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <button
            className={styles.trigger}
            disabled={busy}
            onClick={() => void load(row.id)}
          >
            Mark checked
          </button>
        </article>
      ))}
    </details>
  );
}
