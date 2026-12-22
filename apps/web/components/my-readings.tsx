"use client";
import { UIIcon } from "./ui-icon";
import { readAll } from "./workspace-data";
import s from "./history.module.css";
import { useEffect, useRef, useState } from "react";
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
  const [query, search] = useState("");
  const [status, filter] = useState("");
  useEffect(() => {
    const value = new URLSearchParams(location.search).get("status");
    if (value && ["published", "pending", "rejected"].includes(value))
      filter(value);
  }, []);
  const [all, setAll] = useState<Reading[] | null>(null);
  const [failure, fail] = useState(false);
  const [offset, show] = useState(0);
  const filtering = !!(query.trim() || status);
  const source = initialCursor ? all : rows;
  const matches = (source || []).filter(
    (row) =>
      (!status ||
        (row.status === status &&
          !(status === "rejected" && row.revisedById))) &&
      [row.name, row.address, row.instrument]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const visible = filtering
    ? matches.slice(offset * 25, offset * 25 + 25)
    : rows;
  useEffect(() => {
    if (!filtering || source || failure) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        readAll(controller.signal)
          .then((data) => {
            if (!controller.signal.aborted) setAll(data);
          })
          .catch(() => {
            if (!controller.signal.aborted) fail(true);
          }),
      180,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [filtering, source, failure]);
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
      setAll(null);
      show(0);
      fail(false);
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
      <div className={s.tools}>
        <label>
          <UIIcon name="search" />
          <input
            type="search"
            aria-label="Search readings"
            placeholder="Search places or sensors"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              show(0);
            }}
          />
        </label>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            filter(e.target.value);
            show(0);
          }}
        >
          <option value="">All statuses</option>
          <option value="published">Published</option>
          <option value="pending">Awaiting review</option>
          <option value="rejected">Needs revision</option>
        </select>
        {filtering ? (
          <button
            onClick={() => {
              filter("");
              search("");
              show(0);
            }}
          >
            Clear
          </button>
        ) : (
          <button disabled={busy} onClick={() => load(0, "")}>
            {page ? "Latest readings" : "Refresh"}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="readings-error">
          {error} <a href="/account">Your account</a>
        </p>
      )}
      <div className={s.table}>
        <div className={s.columns} aria-hidden="true">
          <span>Location</span>
          <span>Observed</span>
          <span>Reading</span>
          <span>Status</span>
        </div>
        <div
          ref={list}
          tabIndex={-1}
          className={"submission-list " + s.list}
          aria-busy={busy}
          aria-label={`Readings, page ${(filtering ? offset : page) + 1}`}
        >
          {visible.map((row) => (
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
          {visible.length === 0 && (
            <p>
              {filtering && !source ? (
                failure ? (
                  <button onClick={() => fail(false)}>Retry search</button>
                ) : (
                  "Searching your readings…"
                )
              ) : filtering ? (
                "No readings match these filters."
              ) : (
                "No readings on this page."
              )}
            </p>
          )}
        </div>
      </div>
      {(filtering ? matches.length > 25 : page || next) ? (
        <nav className="readings-pagination" aria-label="Reading pages">
          <button
            className="text-button"
            disabled={busy || !(filtering ? offset : page)}
            onClick={() =>
              filtering ? show(offset - 1) : load(page - 1, cursors[page - 1])
            }
          >
            Newer readings
          </button>
          <span role="status">
            {busy ? "Loading…" : "Page " + ((filtering ? offset : page) + 1)}
          </span>
          <button
            className="text-button"
            disabled={
              busy || (filtering ? (offset + 1) * 25 >= matches.length : !next)
            }
            onClick={() =>
              filtering ? show(offset + 1) : load(page + 1, next)
            }
          >
            Older readings
          </button>
        </nav>
      ) : null}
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
            if (revisionSaved.current) {
              search("");
              filter("");
              void load(0, "");
            } else
              requestAnimationFrame(() => revisionTrigger.current?.focus());
          }}
        />
      )}
    </section>
  );
}
