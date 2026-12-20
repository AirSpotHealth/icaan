"use client";
import dynamic from "next/dynamic";
import { historyMetrics, type HistoryMetric } from "@/lib/history-metrics";
import { SiteHeader } from "./site-header";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  parseMapView,
  type MapCamera,
  type SharedMapView,
} from "@/lib/map-view-link";
import { useSelectionPadding } from "./use-selection-padding";
import { UIIcon } from "./ui-icon";
import { Search } from "./search";
import { MapFilterControls } from "./map-filters";
import { LocationList } from "./location-list";
import { LocationDetails } from "./location-details";
import type { MapFilters } from "@/lib/map-filters";
import { ReadingDialog } from "./reading-dialog";
import {
  readDeviceLink,
  parseEncryptedHandoffHash,
  parseOpenHandoffParams,
  type HandoffPrefill,
} from "@/lib/handoff";
import type { Bounds } from "@/lib/api";
import type { SelectedPlace } from "@/lib/contribution";
import styles from "./map-shell.module.css";
const MapCanvas = dynamic(() => import("./map-canvas"), {
  ssr: false,
  loading: () => (
    <div className="map-loading" role="status">
      Loading map…
    </div>
  ),
});
type ShellProps = {
  initialSelection?: SelectedPlace;
  initialView?: "reading" | "details";
};
export function MapShell(props: ShellProps) {
  return (
    <Suspense
      fallback={
        <div className="map-loading" role="status">
          Loading map…
        </div>
      }
    >
      <LinkedMap {...props} />
    </Suspense>
  );
}
function LinkedMap(props: ShellProps) {
  const query = useSearchParams().toString();
  // Explicit venue/contribution links retain precedence over a camera query.
  const parsed = props.initialSelection
    ? { invalid: false, view: undefined }
    : parseMapView(new URLSearchParams(query));
  return (
    <MapWorkspace
      key={query}
      {...props}
      sharedView={parsed.view}
      invalidLink={parsed.invalid}
    />
  );
}
function MapWorkspace({
  initialSelection,
  initialView = "reading",
  sharedView,
  invalidLink,
}: ShellProps & { sharedView?: SharedMapView; invalidLink: boolean }) {
  const stage = useRef<HTMLElement>(null);
  const [bounds, setBounds] = useState<Bounds>({
    west: -180,
    south: -85,
    east: 180,
    north: 85,
  });
  const [selection, setSelection] = useState<SelectedPlace | null>(
    initialSelection ?? null,
  );
  const [status, setStatus] = useState("Connecting");
  const [adding, setAdding] = useState(false);
  const [showReading, setShowReading] = useState(
    !!initialSelection && initialView === "reading",
  );
  const [filters, setFilters] = useState<MapFilters>(sharedView?.filters ?? {});
  const [camera, setCamera] = useState<MapCamera | null>(
    sharedView?.camera ?? null,
  );
  const [listOpen, setListOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selectionRevision, setSelectionRevision] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  const [handoff, setHandoff] = useState<HandoffPrefill | null>(null);
  const [handoffNotice, setHandoffNotice] = useState("");
  const [userLocation, setUserLocation] = useState<{
    longitude: number;
    latitude: number;
  } | null>(null);
  const linkRequest = useRef<AbortController | null>(null);
  const [checkingLink, setCheckingLink] = useState(false);
  function cancelAdd() {
    linkRequest.current?.abort();
    setCheckingLink(false);
    setAdding(false);
    setHandoff(null);
    setHandoffNotice("");
  }
  useEffect(() => {
    let active = true;
    async function checkHandoff() {
      const { hash, search, pathname } = window.location;
      const encrypted = parseEncryptedHandoffHash(hash);
      const deviceLink = new URLSearchParams(hash.slice(1)).has("kid");
      const open = deviceLink
        ? null
        : (parseOpenHandoffParams(hash) ?? parseOpenHandoffParams(search));
      if (!deviceLink && !open) return;
      linkRequest.current?.abort();
      const controller = new AbortController();
      linkRequest.current = controller;
      if (hash) window.history.replaceState(null, "", pathname + search);
      setListOpen(false);
      setHandoff(null);
      setHandoffNotice("");
      setSelection(null);
      setShowReading(false);
      setAdding(true);
      setCheckingLink(!!encrypted);
      try {
        if (!encrypted && !open)
          throw new Error(
            "Incomplete device link. Open a new link from your monitor.",
          );
        const prefill = encrypted
          ? await readDeviceLink(encrypted, controller.signal)
          : open!;
        if (controller.signal.aborted) return;
        setHandoff(prefill);
        // A historical reading may be from somewhere else entirely. Never
        // use the map centre, current GPS fix or a placeholder as its venue.
        const explicit =
          prefill.latitude !== undefined && prefill.longitude !== undefined
            ? {
                latitude: prefill.latitude,
                longitude: prefill.longitude,
                name: prefill.name ?? "",
                address: prefill.address,
              }
            : initialSelection;
        if (explicit) {
          setSelection(explicit);
          setShowReading(true);
          setAdding(false);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setAdding(false);
        setHandoffNotice(
          error instanceof Error && error.constructor === Error
            ? error.message
            : "Couldn’t load the reading. Open the link again.",
        );
      } finally {
        if (!controller.signal.aborted) setCheckingLink(false);
      }
    }
    // Let the development Strict Mode cleanup run before consuming a one-use hash.
    queueMicrotask(() => {
      if (active) void checkHandoff();
    });
    const onHash = () => void checkHandoff();
    window.addEventListener("hashchange", onHash);
    return () => {
      active = false;
      linkRequest.current?.abort();
      window.removeEventListener("hashchange", onHash);
    };
  }, [initialSelection]);
  const cameraPadding = useSelectionPadding(
    stage,
    !showReading ? selection?.id : undefined,
  );
  function closeSelection() {
    setSelection(null);
    setShowReading(false);
    requestAnimationFrame(() =>
      document.getElementById("place-search")?.focus(),
    );
  }
  function selectPlace(place: SelectedPlace) {
    if (checkingLink) return;
    setHandoffNotice("");
    setListOpen(false);
    setSelection(place);
    setShowReading(adding || !!handoff || !place.id);
    setAdding(false);
  }
  function closeReading() {
    setHandoff(null);
    setHandoffNotice("");
    if (selection?.id) setShowReading(false);
    else closeSelection();
  }
  const activeMetric: HistoryMetric = filters.metric ?? "co2";
  function selectMetric(nextMetric: HistoryMetric) {
    if (nextMetric === activeMetric) return;
    setCount(null);
    setFilters((prev) => {
      const next: MapFilters = { ...prev };
      if (nextMetric === "co2") delete next.metric;
      else next.metric = nextMetric;
      return next;
    });
  }
  const metricPills: Array<{ key: HistoryMetric; label: string }> = [
    { key: "co2", label: "CO₂" },
    { key: "pm25", label: "PM₂.₅" },
    { key: "temperature", label: "Temp" },
    { key: "humidity", label: "Humidity" },
  ];

  return (
    <main className={`map-app ${styles.explorer}`}>
      <h1 className="sr-only">ICAAN air-quality map</h1>
      <a className="skip" href="#place-search">
        Skip to place search
      </a>
      <SiteHeader />
      <section
        ref={stage}
        className="map-stage"
        aria-label="Indoor air-quality map"
        data-connection={status}
        data-adding={adding}
        onKeyDown={(event) => {
          if (event.key === "Escape" && adding) cancelAdd();
        }}
      >
        <MapCanvas
          initialCamera={sharedView?.camera}
          onCamera={setCamera}
          selection={selection}
          cameraPadding={cameraPadding}
          onBounds={setBounds}
          onStatus={setStatus}
          filters={filters}
          onCount={setCount}
          onRevision={setRevision}
          onUserLocation={(longitude, latitude) => {
            const loc = { longitude, latitude };
            setUserLocation(loc);
          }}
          onSelectionRevision={setSelectionRevision}
          onSelect={selectPlace}
        />
        <div className="map-sidebar">
          <div className="map-search">
            <Search
              bounds={bounds}
              near={userLocation}
              onSelect={selectPlace}
            />
            <MapFilterControls
              initialFilters={sharedView?.filters}
              currentMetric={activeMetric}
              listOpen={listOpen}
              onListToggle={() => {
                setListOpen(!listOpen);
                setSelection(null);
                if (!handoff && !checkingLink) setAdding(false);
              }}
              onOpen={() => {
                setSelection(null);
                if (!handoff && !checkingLink) setAdding(false);
              }}
              count={count}
              onApply={(f) => {
                setCount(null);
                setFilters(f);
              }}
            />
          </div>
          {!listOpen && !selection && (
            <div
              className="metric-switcher"
              role="group"
              aria-label="Indoor air quality metric"
            >
              {metricPills.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={activeMetric === item.key}
                  onClick={() => selectMetric(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          {invalidLink && (
            <p className="map-link-notice" role="status">
              This map link has invalid settings. Showing the default view.
            </p>
          )}
          {listOpen && (
            <LocationList
              camera={camera}
              bounds={bounds}
              filters={filters}
              revision={revision}
              onSelect={selectPlace}
              onClose={() => {
                setListOpen(false);
                requestAnimationFrame(() =>
                  document.getElementById("map-list-toggle")?.focus(),
                );
              }}
            />
          )}
          {selection?.id && !showReading && (
            <LocationDetails
              key={selection.id}
              place={selection}
              metric={filters.metric ?? "co2"}
              revision={selectionRevision}
              onAdd={() => setShowReading(true)}
              onClose={closeSelection}
            />
          )}
        </div>
        {status !== "Map configuration required" &&
          status !== "Connecting" &&
          status !== "Live · connected" && (
            <div className="map-problem" role="status">
              {status.includes("Reconnecting") || status.includes("interrupted")
                ? "Updates paused. Displayed readings may be out of date."
                : "Some map information is unavailable. Please try again shortly."}
            </div>
          )}
        {!selection && !listOpen && (
          <div className="map-actions">
            {adding && (
              <span role="status">
                {checkingLink ? (
                  "Loading reading…"
                ) : handoff ? (
                  <>
                    {handoff.co2 != null && (
                      <strong>{handoff.co2} ppm · </strong>
                    )}
                    Tap where you took this reading
                  </>
                ) : (
                  "Tap a place or anywhere on the map"
                )}
              </span>
            )}
            <button
              className="contribute-action"
              aria-pressed={adding}
              onClick={() => {
                if (adding) cancelAdd();
                else {
                  setHandoffNotice("");
                  setAdding(true);
                }
              }}
            >
              <UIIcon name={adding ? "close" : "plus"} />
              {adding ? "Cancel" : "Add reading"}
            </button>
          </div>
        )}
        {!selection && !listOpen && (
          <details className="map-key">
            <summary aria-label="About this map" title="About this map">
              <span>
                {historyMetrics[filters.metric ?? "co2"].label} ·{" "}
                {historyMetrics[filters.metric ?? "co2"].unit}
              </span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="8" />
                <path d="M10 9v5M10 6v1" />
              </svg>
            </summary>
            <div className="map-key-body">
              {(filters.metric ?? "co2") === "co2" && (
                <ul className="map-key-scale" aria-label="CO₂ level scale">
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#10b981" }}
                    />
                    <strong>Good</strong>
                    <span>≤ 800 ppm</span>
                  </li>
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#f59e0b" }}
                    />
                    <strong>Moderate</strong>
                    <span>801–1,000 ppm</span>
                  </li>
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#ef4444" }}
                    />
                    <strong>Elevated</strong>
                    <span>&gt; 1,000 ppm</span>
                  </li>
                  <li>
                    <span className="key-swatch key-swatch-cluster" />
                    <strong>Group</strong>
                    <span>Location count</span>
                  </li>
                </ul>
              )}
              {filters.metric === "pm25" && (
                <ul className="map-key-scale" aria-label="PM₂.₅ level scale">
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#10b981" }}
                    />
                    <strong>Good</strong>
                    <span>≤ 12 µg/m³</span>
                  </li>
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#f59e0b" }}
                    />
                    <strong>Moderate</strong>
                    <span>12.1–35 µg/m³</span>
                  </li>
                  <li>
                    <span
                      className="key-swatch"
                      style={{ background: "#ef4444" }}
                    />
                    <strong>Elevated</strong>
                    <span>&gt; 35 µg/m³</span>
                  </li>
                  <li>
                    <span className="key-swatch key-swatch-cluster" />
                    <strong>Group</strong>
                    <span>Location count</span>
                  </li>
                </ul>
              )}
              <p>
                Explore indoor air measurements shared at each location. Select
                a point to see its reading and date.
              </p>
              <p>
                Numbers in dark circles count grouped locations. At street
                level, readings show the selected measurement where space
                allows. A measurement describes conditions when measured, which
                may have changed.
              </p>
            </div>
          </details>
        )}
        {selection && showReading && (
          <ReadingDialog
            key={`${selection.id ?? ""}:${selection.latitude}:${selection.longitude}:${handoff?.observedAt ?? ""}:${handoff?.co2 ?? ""}`}
            place={selection}
            handoff={handoff}
            onClose={closeReading}
          />
        )}
        {handoffNotice && !showReading && (
          <p className="location-notice" role="status">
            {handoffNotice}
          </p>
        )}
      </section>
    </main>
  );
}
