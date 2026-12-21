"use client";
import { useEffect, useRef, useState } from "react";
import type { SelectedPlace } from "@/lib/contribution";
import { useLiveLocation } from "./use-live-location";
import { ReadingAge, useReadingClock } from "./reading-age";
import { UIIcon } from "./ui-icon";
import { ReadingReport } from "@/components/reading-report";
import { ReadingCredit } from "@/components/reading-credit";
import { ReadingMetrics } from "./reading-metrics";
import { History } from "./history";
import { ShareLocation } from "./share-location";
import {
  formatMeasurement,
  historyMetrics,
  type HistoryMetric,
} from "@/lib/history-metrics";
import { getAirQualityBand } from "@/lib/air-quality";
import { getPlaceTypeLabel } from "@/lib/place-types";
export function LocationDetails({
  place,
  revision,
  metric = "co2",
  onAdd,
  onClose,
}: {
  place: SelectedPlace;
  revision: number;
  metric?: HistoryMetric;
  onAdd: () => void;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { data, error, historyRevision, retry } = useLiveLocation(
    place.id,
    revision,
  );
  const now = useReadingClock(Boolean(data));
  const measurement = historyMetrics[metric];
  const value = data?.[metric];
  const band = value != null ? getAirQualityBand(metric, value) : null;
  return (
    <aside
      className="location-details"
      aria-label="Location details"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header>
        <div className="location-detail-heading">
          <h2 title={data?.name ?? place.name}>{data?.name ?? place.name}</h2>
          {(data?.placeType ?? place.placeType) && (
            <p className="detail-category">
              {getPlaceTypeLabel(data?.placeType ?? place.placeType)}
            </p>
          )}
          {(data?.address ?? place.address) && (
            <p title={data?.address ?? place.address}>
              {data?.address ?? place.address}
            </p>
          )}
        </div>
        <button
          ref={close}
          className="icon-button"
          onClick={onClose}
          aria-label="Close location details"
        >
          <UIIcon name="close" />
        </button>
      </header>
      <div
        className="location-detail-body"
        tabIndex={0}
        role="region"
        aria-label="Readings and history"
      >
        {error && (
          <div role="alert">
            <p>
              {error} {data && "Showing the earlier reading."}
            </p>
            <button className="text-button" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {!data && !error ? (
          <p role="status" className="detail-loading">
            Loading readings…
          </p>
        ) : data?.summaryHour && !data.observedAt ? (
          <>
            <p>Historical summaries only</p>
            <History
              id={data.id}
              initialMetric={metric}
              observedAt={data.summaryHour}
              revision={historyRevision}
            />
          </>
        ) : data && !data.observedAt ? (
          <p className="detail-loading">No readings yet</p>
        ) : data?.observedAt ? (
          <>
            <div
              className="detail-hero"
              style={
                band
                  ? ({
                      "--band-color": band.color,
                      "--band-text": band.textColor,
                      "--band-bg": band.bgColor,
                      "--band-border": band.borderColor,
                    } as React.CSSProperties)
                  : undefined
              }
            >
              <div className="detail-hero-top">
                <p className="detail-label">
                  Latest {measurement.label} reading
                </p>
                {band && band.level !== "neutral" && (
                  <span className="aq-pill">{band.label}</span>
                )}
              </div>
              {value != null ? (
                <div className="detail-value">
                  <strong>{formatMeasurement(value, metric)}</strong>
                  <span>{measurement.unit}</span>
                </div>
              ) : (
                <p className="detail-missing" role="status">
                  No {measurement.label.toLowerCase()} value in this reading.
                </p>
              )}
              {band?.percent !== undefined && (
                <div className="aq-scale" aria-hidden="true">
                  <div className="aq-scale-track">
                    <span
                      className="aq-scale-marker"
                      style={{ left: `${band.percent}%` }}
                    />
                  </div>
                  <div className="aq-scale-labels">
                    <span>{metric === "co2" ? "400" : "0"}</span>
                    <span>{metric === "co2" ? "800" : "12"}</span>
                    <span>{metric === "co2" ? "1,000" : "35"}</span>
                    <span>{metric === "co2" ? "1,800+" : "55+"}</span>
                  </div>
                </div>
              )}
              <p className="detail-time">
                Measured <ReadingAge value={data.observedAt} now={now} /> ·{" "}
                <time dateTime={data.observedAt}>
                  {new Date(data.observedAt).toLocaleDateString("en-AU", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    timeZone: "UTC",
                  })}{" "}
                  · {new Date(data.observedAt).toISOString().slice(11, 16)} UTC
                </time>
              </p>
            </div>
            <ReadingCredit credit={data.credit} />
            <ReadingMetrics reading={data} primary={metric} />
            <p className="muted detail-disclaimer">
              Conditions may have changed since this reading.
            </p>
            <details
              className="detail-history"
              onToggle={(e) => setHistoryOpen(e.currentTarget.open)}
            >
              <summary>View recent history</summary>
              {historyOpen && (
                <History
                  id={data.id}
                  initialMetric={metric}
                  observedAt={data.observedAt}
                  revision={historyRevision}
                />
              )}
            </details>
            <ReadingReport
              key={data.id + ":" + data.revision}
              venueId={data.id}
              revision={data.revision}
            />
            <div className="detail-links">
              <a className="text-button" href={`/venues/${data.id}`}>
                Open full location page
                <UIIcon name="arrowRight" width={15} height={15} />
              </a>
              <ShareLocation id={data.id} name={data.name} />
            </div>
          </>
        ) : null}
      </div>
      {data && (
        <footer className="location-detail-action">
          <button className="button" onClick={onAdd}>
            <UIIcon name="plus" /> Add a reading here
          </button>
        </footer>
      )}
    </aside>
  );
}
