"use client";
import { useEffect, useRef, useState } from "react";
import { formatMeasurement, historyMetrics } from "@/lib/history-metrics";
import { UIIcon } from "./ui-icon";
import { api, type Bounds, type Point } from "@/lib/api";
import type { MapFilters } from "@/lib/map-filters";
import { mapViewPath, type MapCamera } from "@/lib/map-view-link";
import { ShareLink } from "./share-link";
import { downloadLocations } from "@/lib/location-export";
import { getAirQualityBand } from "@/lib/air-quality";

const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

export function LocationList({
  camera,
  bounds,
  filters,
  revision,
  onSelect,
  onClose,
}: {
  camera: MapCamera | null;
  bounds: Bounds;
  filters: MapFilters;
  revision: number;
  onSelect: (point: Point) => void;
  onClose: () => void;
}) {
  const metric = filters.metric ?? "co2";
  const [resultMetric, setResultMetric] = useState(metric);
  const [rows, setRows] = useState<Point[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const close = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const hasLoaded = useRef(false);
  const latestRevision = useRef(revision);
  latestRevision.current = revision;
  useEffect(() => {
    close.current?.focus();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    setPage(0);
    let requestedRevision = -1;
    let inFlight = false;
    async function refresh() {
      if (inFlight || requestedRevision === latestRevision.current) return;
      inFlight = true;
      requestedRevision = latestRevision.current;
      const startedRevision = requestedRevision;
      try {
        const { data, error } = await api.GET("/api/v1/map/snapshot", {
          params: { query: { ...bounds, ...filters } },
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(4000),
          ]),
          cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if (!data || error) throw Error();
        // A response behind the requested watermark must not restore stale rows.
        if (data.revision < startedRevision) {
          requestedRevision = -1;
          throw Error("Snapshot is behind the live revision");
        }
        setRows(
          [...data.points].sort(
            (a, b) =>
              nameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id),
          ),
        );
        setResultMetric(metric);
        setTruncated(data.truncated);
        setPage((current) =>
          Math.min(
            current,
            Math.max(0, Math.ceil(data.points.length / 25) - 1),
          ),
        );
        setError(false);
        setLoading(false);
        hasLoaded.current = true;
      } catch {
        if (!controller.signal.aborted) {
          setError(true);
          setLoading(false);
        }
      } finally {
        inFlight = false;
      }
    }
    // Fetch immediately on first open; debounce subsequent camera pan/zoom changes.
    // Never restart this timer for live revisions so browsing stays responsive.
    const delay = hasLoaded.current ? 150 : 0;
    const timer = setTimeout(() => void refresh(), delay);
    const interval = setInterval(() => void refresh(), 1000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
      controller.abort();
    };
  }, [bounds, filters, retry, metric]);
  function changePage(next: number) {
    setPage(next);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>("button")?.focus(),
    );
  }
  const shown = rows.slice(page * 25, (page + 1) * 25);
  return (
    <aside
      id="map-location-list"
      className="location-details location-list"
      aria-label="Locations in this area"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header>
        <h2>Locations in view</h2>
        <button
          ref={close}
          className="icon-button"
          onClick={onClose}
          aria-label="Close location list"
        >
          <UIIcon name="close" />
        </button>
      </header>
      <div className="location-detail-body">
        <p className="muted">
          Latest readings within your map area and filters.
        </p>
        {camera && (
          <ShareLink
            path={mapViewPath(camera, filters)}
            title="ICAAN map view"
            subject="view"
          />
        )}
        {loading || (resultMetric !== metric && !error) ? (
          <p role="status">Updating locations…</p>
        ) : error ? (
          <div role="alert">
            <p>Locations couldn’t load.</p>
            <button className="text-button" onClick={() => setRetry(retry + 1)}>
              Try again
            </button>
          </div>
        ) : (
          <>
            <div className="location-list-summary">
              <p role="status" id="location-result-count">
                {truncated
                  ? "First 2,000 matching locations. Zoom in to narrow the area."
                  : `${rows.length} matching locations`}
              </p>
            </div>
            <div className="location-list-tools">
              {rows.length > 0 && (
                <button
                  className="location-export"
                  aria-describedby="location-result-count"
                  title={`Download all ${rows.length.toLocaleString()} results`}
                  onClick={() => downloadLocations(rows, metric)}
                >
                  Download CSV
                </button>
              )}
            </div>
            {!rows.length && (
              <p>No readings match here. Move the map or clear your filters.</p>
            )}
            <ul className="location-rows" ref={list}>
              {shown.map((row) => {
                const numeric = metric === "co2" ? row.co2 : row.value;
                const band =
                  numeric !== undefined
                    ? getAirQualityBand(metric, numeric)
                    : null;
                return (
                  <li key={row.id}>
                    <button onClick={() => onSelect(row)}>
                      <span className="row-place">
                        <strong>{row.name}</strong>
                        {row.address && <small>{row.address}</small>}
                        {!row.observedAt ? (
                          <small>No readings yet</small>
                        ) : (
                          <time dateTime={row.observedAt}>
                            {new Date(row.observedAt).toLocaleDateString(
                              undefined,
                              {
                                timeZone: "UTC",
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              },
                            )}{" "}
                            · UTC
                          </time>
                        )}
                      </span>
                      <span
                        className="row-reading"
                        style={
                          band
                            ? {
                                color: band.textColor,
                                backgroundColor: band.bgColor,
                                borderColor: band.borderColor,
                              }
                            : undefined
                        }
                      >
                        <span className="row-reading-value">
                          {numeric === undefined
                            ? "—"
                            : formatMeasurement(numeric, metric)}
                        </span>
                        <small>
                          {historyMetrics[metric].unit}{" "}
                          {historyMetrics[metric].label}
                        </small>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {rows.length > 25 && (
              <nav className="list-pagination" aria-label="Location pages">
                <button
                  disabled={page === 0}
                  onClick={() => changePage(page - 1)}
                >
                  Previous
                </button>
                <span>
                  {page + 1} / {Math.ceil(rows.length / 25)}
                </span>
                <button
                  disabled={(page + 1) * 25 >= rows.length}
                  onClick={() => changePage(page + 1)}
                >
                  Next
                </button>
              </nav>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
