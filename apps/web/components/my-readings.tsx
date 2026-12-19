"use client";
import { useRef, useState } from "react";
import type { components } from "@/lib/api.generated";
import { ReadingDialog } from "./reading-dialog";
import { SubmissionReading } from "./submission-reading";
type Reading = components["schemas"]["Submission"];
export function MyReadings({
  initial,
  initialCursor,
}: {
  initial: Reading[];
  initialCursor: string;
}) {
  const [rows, setRows] = useState(initial);
  const [next, setNext] = useState(initialCursor);
  const [cursors, setCursors] = useState([""]);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState<Reading | null>(null);
  const revisionSaved = useRef(false);
  const revisionTrigger = useRef<HTMLElement | null>(null);
  const locked = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  async function load(index: number, cursor: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(`/api/submissions?${query}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data))
        throw Error(data.error || "Your readings couldn’t load. Please retry.");
      setRows(data);
      setNext(response.headers.get("X-Next-Cursor") ?? "");
      setCursors((current) => [...current.slice(0, index), cursor]);
      setPage(index);
      list.current?.focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please retry.");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label="Your submitted readings">
      <div className="readings-toolbar">
        <p>Published readings are visible on the map.</p>
        <button
          className="text-button"
          disabled={busy}
          onClick={() => load(0, "")}
        >
          {page ? "Latest readings" : "Refresh"}
        </button>
      </div>
      {error && (
        <p role="alert" className="readings-error">
          {error} <a href="/account">Your account</a>
        </p>
      )}
      <div className="readings-columns" aria-hidden="true">
        <span>Location</span>
        <span>Observed · UTC</span>
        <span>CO₂ · ppm</span>
        <span>Review</span>
      </div>
      <div
        ref={list}
        tabIndex={-1}
        className="submission-list"
        aria-busy={busy}
        aria-label={`Readings, page ${page + 1}`}
      >
        {rows.map((row) => (
          <SubmissionReading
            key={row.id}
            row={row}
            onRevise={() => {
              revisionTrigger.current = document.activeElement as HTMLElement;
              revisionSaved.current = false;
              setRevision(row);
            }}
          />
        ))}
        {!rows.length && (
          <p>
            No readings on this page. Return to your latest readings to check
            for updates.
          </p>
        )}
      </div>
      <nav className="readings-pagination" aria-label="Reading pages">
        <button
          className="text-button"
          disabled={busy || !page}
          onClick={() => load(page - 1, cursors[page - 1])}
        >
          Newer readings
        </button>
        <span role="status">{busy ? "Loading…" : `Page ${page + 1}`}</span>
        <button
          className="text-button"
          disabled={busy || !next}
          onClick={() => load(page + 1, next)}
        >
          Older readings
        </button>
      </nav>
      {revision && (
        <ReadingDialog
          key={revision.id}
          revision={revision}
          place={{
            id: revision.venueId,
            name: revision.name,
            address: revision.address,
            latitude: revision.latitude,
            longitude: revision.longitude,
          }}
          onSaved={(id) => {
            revisionSaved.current = true;
            setRows((current) =>
              current.map((row) =>
                row.id === revision.id ? { ...row, revisedById: id } : row,
              ),
            );
          }}
          onClose={() => {
            setRevision(null);
            if (revisionSaved.current) void load(0, "");
            else requestAnimationFrame(() => revisionTrigger.current?.focus());
          }}
        />
      )}
    </section>
  );
}
