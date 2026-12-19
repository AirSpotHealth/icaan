"use client";
import { useEffect, useRef, useState } from "react";
import { api, type Bounds } from "@/lib/api";
import { UIIcon } from "./ui-icon";
import { ReadingAge, useReadingClock } from "./reading-age";
import { getAirQualityBand } from "@/lib/air-quality";
import { isPlaceType, type PlaceType } from "@/lib/place-types";
type Selection = {
  longitude: number;
  latitude: number;
  name: string;
  address?: string;
  id?: string;
  observedAt?: string;
  co2?: number;
  provider?: string;
  placeType?: PlaceType;
};
export function Search({
  bounds,
  near,
  onSelect,
}: {
  bounds: Bounds;
  near?: { longitude: number; latitude: number } | null;
  onSelect: (p: Selection) => void;
}) {
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [results, setResults] = useState<Selection[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(-1);
  const [resultQuery, setResultQuery] = useState("");
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = resultQuery === q.trim() ? results : [];
  const isOpen = expanded && q.trim().length >= 3;
  const now = useReadingClock(isOpen);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        setExpanded(false);
        setActive(-1);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => {
    if (active >= 0 && isOpen)
      list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, isOpen]);
  function choose(place: Selection) {
    setExpanded(false);
    setActive(-1);
    onSelect(place);
  }
  const region = useRef(bounds);
  region.current = bounds;
  const nearRef = useRef(near ?? null);
  nearRef.current = near ?? null;
  const external = useRef<AbortController | null>(null);
  const internal = useRef<AbortController | null>(null);
  useEffect(() => {
    external.current?.abort();
    setBusy(false);
    setResults([]);
    setActive(-1);
    if (q.trim().length < 3) {
      setStatus("");
      return;
    }
    const controller = new AbortController();
    internal.current = controller;
    setStatus("Searching locations…");
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      try {
        const { data, error } = await api.GET("/api/v1/search", {
          params: {
            query: {
              q: q.trim(),
              ...region.current,
              ...(nearRef.current
                ? {
                    nearLat: nearRef.current.latitude,
                    nearLng: nearRef.current.longitude,
                  }
                : {}),
              external: false,
            },
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (error || !data) throw Error();
        setResults(data.venues);
        setResultQuery(q.trim());
        setStatus(
          data.venues.length
            ? ""
            : "No readings found here. Try searching all places.",
        );
      } catch {
        if (!controller.signal.aborted)
          setStatus("Search is unavailable. Please try again.");
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
      external.current?.abort();
    };
  }, [q]);
  async function searchPlaces() {
    // Keep focus in the combobox before disabling the busy action; disabling a
    // focused button otherwise closes the popup through its blur handler.
    input.current?.focus({ preventScroll: true });
    internal.current?.abort();
    external.current?.abort();
    const controller = new AbortController();
    external.current = controller;
    setBusy(true);
    setStatus("Searching addresses and places…");
    try {
      const { data, error } = await api.GET("/api/v1/search", {
        params: {
          query: {
            q: q.trim(),
            ...region.current,
            ...(nearRef.current
              ? {
                  nearLat: nearRef.current.latitude,
                  nearLng: nearRef.current.longitude,
                }
              : {}),
          },
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (error || !data) throw Error();
      setResults([
        ...data.venues,
        ...data.places.map((p) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          name: p.name,
          address: p.address,
          provider: p.provider,
          placeType: isPlaceType(p.placeType) ? p.placeType : undefined,
        })),
      ]);
      setResultQuery(q.trim());
      setActive(-1);
      setStatus(
        data.externalStatus === "ok"
          ? data.venues.length + data.places.length
            ? ""
            : "No places found. Try a more specific address."
          : "Wider search is unavailable. Published locations remain searchable.",
      );
    } catch {
      if (!controller.signal.aborted)
        setStatus("Wider search is unavailable. Please try again.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section
      ref={root}
      className="search"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          input.current?.focus();
          setExpanded(false);
          setActive(-1);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setExpanded(false);
          setActive(-1);
        }
      }}
    >
      <label htmlFor="place-search">Find a place</label>
      <div className="search-field">
        <svg
          className="search-icon"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        <input
          ref={input}
          id="place-search"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={isOpen ? "place-results" : undefined}
          aria-activedescendant={
            isOpen && shown[active] ? `place-result-${active}` : undefined
          }
          maxLength={200}
          value={q}
          onFocus={() => setExpanded(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (
              (e.key === "ArrowDown" || e.key === "ArrowUp") &&
              shown.length
            ) {
              e.preventDefault();
              setExpanded(true);
              setActive((value) =>
                e.key === "ArrowDown"
                  ? (value + 1) % shown.length
                  : (value <= 0 ? shown.length : value) - 1,
              );
            } else if (e.key === "Enter" && isOpen && shown.length) {
              e.preventDefault();
              choose(shown[active < 0 ? 0 : active]);
            }
          }}
          onChange={(e) => {
            setExpanded(true);
            setActive(-1);
            setQ(e.target.value);
          }}
          placeholder="Search venues or addresses"
          autoComplete="off"
        />
        {q && (
          <button
            className="search-clear icon-button"
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQ("");
              setActive(-1);
              input.current?.focus();
            }}
          >
            <UIIcon name="close" />
          </button>
        )}
      </div>
      {isOpen && (
        <div className="search-popup">
          <p className={status ? "search-status" : "sr-only"} role="status">
            {status ||
              `${shown.length} results. Use arrow keys to choose a place.`}
          </p>
          <ul
            ref={list}
            id="place-results"
            role="listbox"
            aria-label="Search results"
          >
            {shown.map((p, i) => (
              <li
                key={`${p.id ?? p.name}-${i}`}
                id={`place-result-${i}`}
                role="option"
                aria-selected={active === i}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(p)}
              >
                <span className="result-place">
                  <strong>{p.name}</strong>
                  {p.address && <small>{p.address}</small>}
                </span>
                <span className="result-reading">
                  {p.co2 !== undefined ? (
                    (() => {
                      const band = getAirQualityBand("co2", p.co2);
                      return (
                        <>
                          <strong
                            className="result-reading-pill"
                            style={{
                              color: band.textColor,
                              backgroundColor: band.bgColor,
                              borderColor: band.borderColor,
                            }}
                          >
                            {Math.round(p.co2)} ppm
                          </strong>
                          {p.observedAt && (
                            <ReadingAge value={p.observedAt} now={now} />
                          )}
                        </>
                      );
                    })()
                  ) : p.id ? (
                    <span className="result-reading-muted">
                      Reading available
                    </span>
                  ) : (
                    <span className="result-reading-muted">
                      Place · no readings yet
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {q.trim().length >= 3 && (
            <button
              type="button"
              className="wider-search"
              disabled={busy}
              onClick={searchPlaces}
            >
              {busy ? "Searching…" : "Search addresses & other places"}
            </button>
          )}
          {shown.some((p) => !p.id) && (
            <p className="search-status">
              {shown.some((p) => p.provider === "mapbox") ? (
                <>
                  Places by{" "}
                  <a href="https://www.mapbox.com/about/maps/">Mapbox</a>
                </>
              ) : (
                <>
                  Places by <a href="https://www.geoapify.com/">Geoapify</a> /{" "}
                  <a href="https://www.openstreetmap.org/copyright">
                    OpenStreetMap contributors
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
