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
    let inFlight = false;
    async function refresh() {
      if (inFlight || requestedRevision === latestRevision.current) return;
      inFlight = true;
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
          previous && previous.revision > next.revision ? previous : next,
        );
        setError("");
        setHistoryRevision(startedRevision);
      } catch {
        if (!controller.signal.aborted)
          setError("Could not refresh this location. Please try again.");
      } finally {
        inFlight = false;
      }
    }
    void refresh();
    // A trailing debounce would starve under a continuous stream of changes.
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [id, attempt]);
  return {
    data,
    error,
    historyRevision,
    retry: () => setAttempt((n) => n + 1),
  };
}
