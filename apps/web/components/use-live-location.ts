"use client";
import { useEffect, useRef, useState } from "react";
import { api, type VenueDetail } from "@/lib/api";

/** Refresh only after an applicable live change, at most once per second. */
export function useLiveLocation(id: string | undefined, revision: number) {
  const latestRevision = useRef(revision);
  latestRevision.current = revision;
  const [data, setData] = useState<VenueDetail | null>(null);
  const [error, setError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setData(null);
    setError("");
  }, [id]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let requestedRevision = -1;
    async function refresh() {
      if (requestedRevision === latestRevision.current) return;
      requestedRevision = latestRevision.current;
      const startedRevision = requestedRevision;
      try {
        const result = await api.GET("/api/v1/venues/{id}", {
          params: { path: { id: id! } },
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(4000),
          ]),
          cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if (result.response.status === 404) {
          setData(null);
          setError("This location is no longer available.");
          return;
        }
        if (result.error || !result.data) throw Error();
        const next = result.data;
        setData((previous) =>
          previous && !next.summaryHour && previous.revision > next.revision
            ? previous
            : next,
        );
        setError("");
        setHistoryRevision(startedRevision);
      } catch {
        if (!controller.signal.aborted)
          setError("Could not refresh this location. Please try again.");
      }
    }
    // Wait a full second after completion. Fixed ticks can bunch up when
    // the browser is busy, while a trailing debounce can starve live updates.
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      await refresh();
      if (!controller.signal.aborted) timer = setTimeout(tick, 1000);
    }
    void tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, attempt]);
  return {
    data,
    error,
    historyRevision,
    retry: () => setAttempt((n) => n + 1),
  };
}
