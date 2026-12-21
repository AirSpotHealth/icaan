"use client";
import { useEffect, useRef, useState } from "react";
import { ObservationTime } from "./observation-time";
import {
  ReviewReading,
  type ReviewItem,
  type ReviewDraft,
} from "./review-reading";
const keyOf = (row: ReviewItem) => `${row.subject}:${row.id}`;
const emptyDraft: ReviewDraft = { note: "", checked: false };
export function ReviewQueue({
  initial,
  initialNextCursor = "",
}: {
  initial: ReviewItem[];
  initialNextCursor?: string;
}) {
  const [rows, setRows] = useState(initial);
  const [selected, setSelected] = useState(initial[0] ? keyOf(initial[0]) : "");
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"refresh" | "decision" | null>(null);
  const [cursors, setCursors] = useState([""]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const selections = useRef<Record<string, string>>({});
  const locked = useRef(false);
  const focusReading = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const row = rows.find((r) => keyOf(r) === selected) ?? rows[0];
  const activeKey = row ? keyOf(row) : "";
  const draft = drafts[activeKey] ?? emptyDraft;
  useEffect(() => {
    container.current
      ?.querySelector<HTMLElement>('.review-inbox [aria-current="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focusReading.current) {
      (
        container.current?.querySelector("#reading-title") ??
        container.current?.querySelector(".review-refresh")
      )?.scrollIntoView({ block: "nearest" });
      const target =
        container.current?.querySelector<HTMLElement>("#reading-title") ??
        container.current?.querySelector<HTMLButtonElement>(".review-refresh");
      target?.focus({ preventScroll: true });
      focusReading.current = false;
    }
  }, [activeKey, rows]);
  async function refresh(
    targetPage = pageIndex,
    cursor = cursors[targetPage] ?? "",
  ) {
    if (locked.current) return;
    locked.current = true;
    setBusy("refresh");
    setError("");
    try {
      const query = new URLSearchParams({
        limit: "25",
        ...(cursor ? { cursor } : {}),
      });
      const response = await fetch(`/api/review?${query}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "The queue could not load.");
      if (!Array.isArray(data)) throw Error("The queue could not load.");
      selections.current[cursors[pageIndex]] = activeKey;
      const remembered = selections.current[cursor];
      setSelected(
        data.some((item: ReviewItem) => keyOf(item) === remembered)
          ? remembered
          : data[0]
            ? keyOf(data[0])
            : "",
      );
      setRows(data);
      setNextCursor(response.headers.get("X-Next-Cursor") ?? "");
      setCursors((current) => [...current.slice(0, targetPage), cursor]);
      setPageIndex(targetPage);
      // Drafts belong to readings, not pages. Only a saved decision removes one.
      if (targetPage !== pageIndex) focusReading.current = true;
      setMessage(
        data.length
          ? "Queue updated. Unfinished feedback has been kept."
          : targetPage === 0
            ? "No readings are waiting for review."
            : "No readings remain on this page. Return to the oldest readings to check the queue.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please retry.");
    } finally {
      locked.current = false;
      setBusy(null);
    }
  }
  async function decide(decision: "published" | "rejected") {
    if (!row || locked.current || (decision === "published" && !draft.checked))
      return;
    if (decision === "rejected" && !draft.note.trim()) {
      setError("Add a reason so the contributor knows what to correct.");
      container.current
        ?.querySelector<HTMLTextAreaElement>("textarea")
        ?.focus();
      return;
    }
    locked.current = true;
    setBusy("decision");
    setError("");
    try {
      const response = await fetch("/api/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: row.subject,
          id: row.id,
          decision,
          note: draft.note,
          matchChoice: decision === "published" ? draft.matchChoice : undefined,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error || "Review could not be saved. Please retry.");
      focusReading.current = true;
      const remaining = rows.filter((r) => keyOf(r) !== activeKey);
      const next = remaining[Math.min(rows.indexOf(row), remaining.length - 1)];
      setRows(remaining);
      setSelected(next ? keyOf(next) : "");
      setDrafts((current) => {
        const next = { ...current };
        delete next[activeKey];
        return next;
      });
      setMessage(
        `${row.name}: ${decision === "published" ? "published" : "declined"}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please retry.");
    } finally {
      locked.current = false;
      setBusy(null);
    }
  }
  return (
    <div ref={container} className="review-workbench">
      <div className="review-toolbar">
        <p>
          {rows.length
            ? `${rows.length} awaiting review${nextCursor || pageIndex > 0 ? " on this page" : ""} · oldest first`
            : "No readings on this page"}
        </p>
        <button
          className="text-button review-refresh"
          disabled={!!busy}
          onClick={() => refresh()}
        >
          {busy === "refresh"
            ? "Refreshing…"
            : rows.length
              ? "Refresh queue"
              : "Check for more"}
        </button>
      </div>
      <p className="review-status" role="status">
        {message}
      </p>
      {(pageIndex > 0 || nextCursor) && (
        <nav className="review-pagination" aria-label="Review pages">
          <button
            disabled={!!busy || pageIndex === 0}
            onClick={() => refresh(0, "")}
            aria-label="Return to oldest readings"
          >
            Oldest
          </button>
          <button
            disabled={!!busy || pageIndex === 0}
            onClick={() => refresh(pageIndex - 1)}
            aria-label="Previous review page"
          >
            Previous
          </button>
          <span>Page {pageIndex + 1}</span>
          <button
            disabled={!!busy || !nextCursor}
            onClick={() => refresh(pageIndex + 1, nextCursor)}
            aria-label="Next review page"
          >
            Next
          </button>
        </nav>
      )}
      {error && busy !== "decision" && !row && <p role="alert">{error}</p>}
      {row ? (
        <div className="review-layout">
          <nav className="review-inbox" aria-label="Readings awaiting review">
            <ol>
              {rows.map((item) => (
                <li key={keyOf(item)}>
                  <button
                    disabled={!!busy}
                    aria-current={
                      keyOf(item) === activeKey ? "true" : undefined
                    }
                    onClick={() => {
                      focusReading.current = true;
                      setSelected(keyOf(item));
                      setError("");
                    }}
                  >
                    <strong>{item.name}</strong>
                    <span>
                      {item.co2 != null
                        ? `${item.co2.toLocaleString()} ppm`
                        : item.pm25 != null
                          ? `${item.pm25} µg/m³ PM₂.₅`
                          : item.temperature != null
                            ? `${item.temperature} °C`
                            : item.humidity != null
                              ? `${item.humidity}% RH`
                              : "Reading"}{" "}
                      · {item.venueId ? "Existing location" : "New location"}
                    </span>
                    <ObservationTime value={item.observedAt} />
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <ReviewReading
            row={row}
            draft={draft}
            busy={!!busy}
            error={error}
            onDraft={(value) =>
              setDrafts((current) => ({ ...current, [activeKey]: value }))
            }
            onDecide={decide}
          />
        </div>
      ) : (
        <section className="review-empty">
          <h2>{message ? "This page is clear." : "No readings waiting."}</h2>
          <p>
            {pageIndex > 0
              ? "Return to the oldest readings to check the queue, or continue to the next page."
              : "Use “Check for more” to load any remaining or newly submitted readings."}
          </p>
        </section>
      )}
    </div>
  );
}
