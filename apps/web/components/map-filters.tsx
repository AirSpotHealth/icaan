"use client";
import { useEffect, useRef, useState } from "react";
import { UIIcon } from "./ui-icon";
import { historyMetrics, type HistoryMetric } from "@/lib/history-metrics";
import type { MapFilters } from "@/lib/map-filters";
import { PLACE_TYPES, isPlaceType, type PlaceType } from "@/lib/place-types";
export function MapFilterControls({
  initialFilters = {},
  currentMetric,
  listOpen,
  onListToggle,
  onOpen,
  onApply,
  count,
}: {
  initialFilters?: MapFilters;
  currentMetric?: HistoryMetric;
  onApply: (filters: MapFilters) => void;
  count: number | null;
  listOpen: boolean;
  onListToggle: () => void;
  onOpen: () => void;
}) {
  const initial = {
    metric: initialFilters.metric ?? "co2",
    placeType: initialFilters.placeType ?? ("" as PlaceType | ""),
    min:
      initialFilters.co2Min === undefined ? "" : String(initialFilters.co2Min),
    max:
      initialFilters.co2Max === undefined ? "" : String(initialFilters.co2Max),
    from: initialFilters.since?.slice(0, 10) ?? "",
    to: initialFilters.until
      ? new Date(new Date(initialFilters.until).getTime() - 86400000)
          .toISOString()
          .slice(0, 10)
      : "",
  };
  const [open, setOpen] = useState(false),
    [metric, setMetric] = useState(initial.metric),
    [placeType, setPlaceType] = useState<PlaceType | "">(initial.placeType),
    [min, setMin] = useState(initial.min),
    [max, setMax] = useState(initial.max),
    [from, setFrom] = useState(initial.from),
    [to, setTo] = useState(initial.to),
    [error, setError] = useState(""),
    [active, setActive] = useState(Object.keys(initialFilters).length > 0);
  const applied = useRef(initial);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!currentMetric) return;
    applied.current = { ...applied.current, metric: currentMetric };
    setMetric(currentMetric);
    const hasOther =
      applied.current.placeType !== "" ||
      applied.current.min !== "" ||
      applied.current.max !== "" ||
      applied.current.from !== "" ||
      applied.current.to !== "";
    setActive(currentMetric !== "co2" || hasOther);
  }, [currentMetric]);
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLHeadingElement>("h2")?.focus();
  }, [open]);
  function close() {
    setMetric(applied.current.metric);
    setPlaceType(applied.current.placeType);
    setMin(applied.current.min);
    setMax(applied.current.max);
    setFrom(applied.current.from);
    setTo(applied.current.to);
    setError("");
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !controls.current?.contains(event.target)
      ) {
        setMetric(applied.current.metric);
        setPlaceType(applied.current.placeType);
        setMin(applied.current.min);
        setMax(applied.current.max);
        setFrom(applied.current.from);
        setTo(applied.current.to);
        setError("");
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  function apply(e: React.FormEvent) {
    e.preventDefault();
    if (
      (min !== "" && max !== "" && Number(min) > Number(max)) ||
      (from && to && from > to)
    ) {
      setError("The start of each range must come before its end.");
      return;
    }
    setError("");
    const f: MapFilters = {};
    if (metric !== "co2") f.metric = metric;
    if (placeType !== "" && isPlaceType(placeType)) f.placeType = placeType;
    if (min !== "") f.co2Min = Number(min);
    if (max !== "") f.co2Max = Number(max);
    if (from) f.since = new Date(from + "T00:00:00Z").toISOString();
    if (to) {
      const d = new Date(to + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + 1);
      f.until = d.toISOString();
    }
    applied.current = { metric, placeType, min, max, from, to };
    onApply(f);
    setActive(Object.keys(f).length > 0);
    close();
  }
  function clear() {
    applied.current = {
      metric: "co2",
      placeType: "",
      min: "",
      max: "",
      from: "",
      to: "",
    };
    setMetric("co2");
    setPlaceType("");
    setMin("");
    setMax("");
    setFrom("");
    setTo("");
    setActive(false);
    setError("");
    onApply({});
  }
  return (
    <div className="filter-control" ref={controls}>
      <button
        ref={trigger}
        type="button"
        className={active ? "filter-toggle active" : "filter-toggle"}
        aria-label={active ? "Filters · On" : "Filters"}
        title={active ? "Filters · On" : "Filters"}
        aria-expanded={open}
        aria-controls="map-filters"
        onClick={() => {
          if (open) close();
          else {
            onOpen();
            setOpen(true);
          }
        }}
      >
        <UIIcon name="filter" />
        <span className="control-label">Filters{active ? " · On" : ""}</span>
      </button>
      <button
        type="button"
        className="location-list-toggle"
        aria-label="List of locations"
        title="List of locations"
        id="map-list-toggle"
        aria-controls="map-location-list"
        aria-expanded={listOpen}
        onClick={() => {
          close();
          onListToggle();
        }}
      >
        <UIIcon name="list" />
        <span className="control-label">Locations</span>
      </button>
      {active && (
        <span className="filter-count" role="status">
          {count === null
            ? "Updating…"
            : count === 2000
              ? "2,000+ locations"
              : `${count.toLocaleString()} locations`}
        </span>
      )}
      {open && (
        <form
          ref={panel}
          id="map-filters"
          className="filter-panel"
          onSubmit={apply}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        >
          <header className="filter-heading">
            <h2 tabIndex={-1}>Filter readings</h2>
            <button
              type="button"
              className="filter-close icon-button"
              aria-label="Close filters"
              onClick={close}
            >
              <UIIcon name="close" />
            </button>
          </header>
          <div className="filter-body">
            <label className="map-metric-select">
              Show on map
              <select
                value={metric}
                onChange={(event) =>
                  setMetric(event.target.value as typeof metric)
                }
              >
                {Object.entries(historyMetrics).map(([value, item]) => (
                  <option key={value} value={value}>
                    {item.label} · {item.unit}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Uses each location’s latest reading. Locations without this
              measurement are hidden.
            </p>
            <label className="map-metric-select">
              Place category
              <select
                value={placeType}
                onChange={(event) =>
                  setPlaceType(
                    isPlaceType(event.target.value) ? event.target.value : "",
                  )
                }
              >
                <option value="">All categories</option>
                {PLACE_TYPES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>CO₂ · ppm</legend>
              <div className="field-pair">
                <label>
                  Minimum
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    value={min}
                    onChange={(e) => setMin(e.target.value)}
                    placeholder="Any"
                  />
                </label>
                <label>
                  Maximum
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    value={max}
                    onChange={(e) => setMax(e.target.value)}
                    placeholder="Any"
                  />
                </label>
              </div>
            </fieldset>
            <fieldset>
              <legend>Observed date · UTC</legend>
              <div className="field-pair">
                <label>
                  From
                  <input
                    type="date"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </label>
                <label>
                  To
                  <input
                    type="date"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </label>
              </div>
            </fieldset>
          </div>
          <footer className="filter-footer">
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            <div className="filter-actions">
              <button type="button" onClick={clear}>
                Clear all
              </button>
              <button className="button">Apply filters</button>
            </div>
          </footer>
        </form>
      )}
    </div>
  );
}
