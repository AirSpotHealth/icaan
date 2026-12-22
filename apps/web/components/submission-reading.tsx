"use client";
import { useEffect, useRef } from "react";
import { UIIcon } from "./ui-icon";
import { WorkspaceDate, useWorkspace, degrees } from "./workspace-options";
import type { Reading } from "./workspace-data";
import s from "./history.module.css";

export function measurement(row: Reading, temperature: string) {
  if (row.co2 != null) return row.co2.toLocaleString() + " ppm";
  if (row.pm25 != null) return row.pm25 + " µg/m³";
  if (row.temperature != null) return degrees(row.temperature, temperature);
  if (row.humidity != null) return row.humidity + "% RH";
  return "—";
}
export function statusLabel(row: Reading) {
  return row.status === "published"
    ? "Published"
    : row.status === "pending"
      ? "Awaiting review"
      : row.revisedById
        ? "Revision submitted"
        : "Needs revision";
}
export function SubmissionReading({
  row,
  onRevise,
}: {
  row: Reading;
  onRevise?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { prefs } = useWorkspace();
  const revise = row.status === "rejected" && !row.revisedById && onRevise;
  const url =
    row.status === "published" && row.publishedVenueId
      ? "/venues/" + row.publishedVenueId
      : "";
  const badge = (
    <span
      className={s.badge}
      data-state={row.revisedById ? "pending" : row.status}
    >
      {statusLabel(row)}
    </span>
  );
  useEffect(() => {
    if (
      new URLSearchParams(location.search).get("reading") === row.id &&
      !dialog.current?.open
    )
      dialog.current?.showModal();
  }, [row.id]);
  const close = () => dialog.current?.close();
  return (
    <article className={"reading-row " + s.item}>
      <h2>
        <button
          className={s.open}
          onClick={() => dialog.current?.showModal()}
          aria-haspopup="dialog"
        >
          {row.name}
        </button>
      </h2>
      <WorkspaceDate value={row.observedAt} />
      <strong className="reading-number">
        {measurement(row, prefs.temperature)}
      </strong>
      <div className={s.state}>
        {revise ? (
          <button
            aria-label="Revise reading"
            className={s.revise}
            onClick={onRevise}
          >
            {badge}
          </button>
        ) : (
          badge
        )}
        {url && (
          <a
            className={s.out}
            aria-label="View published location"
            href={url}
            title="View published location"
          >
            ↗
          </a>
        )}
      </div>
      <button
        className={s.expand}
        onClick={() => dialog.current?.showModal()}
        aria-haspopup="dialog"
        aria-label={"Measurement details for " + row.name}
      >
        <UIIcon name="chevron" />
      </button>
      <dialog
        className={s.panel}
        ref={dialog}
        aria-labelledby={"title-" + row.id}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div>
          <header>
            <small>Measurement details</small>
            <button aria-label="Close details" onClick={close}>
              <UIIcon name="close" />
            </button>
          </header>
          <h3 id={"title-" + row.id}>{row.name}</h3>
          <p>{row.address}</p>
          {badge}
          {row.reviewNote && (
            <aside>
              <strong>Reviewer feedback</strong>
              <p>{row.reviewNote}</p>
            </aside>
          )}
          <dl>
            <dt>Observed</dt>
            <dd>
              <WorkspaceDate value={row.observedAt} />
            </dd>
            {row.co2 != null && (
              <>
                <dt>CO₂</dt>
                <dd>{row.co2} ppm</dd>
              </>
            )}
            {row.pm25 != null && (
              <>
                <dt>PM₂.₅</dt>
                <dd>{row.pm25} µg/m³</dd>
              </>
            )}
            {row.temperature != null && (
              <>
                <dt>Temperature</dt>
                <dd>{degrees(row.temperature, prefs.temperature)}</dd>
              </>
            )}
            {row.humidity != null && (
              <>
                <dt>Humidity</dt>
                <dd>{row.humidity}%</dd>
              </>
            )}
            <dt>Instrument</dt>
            <dd>{row.instrument || "Not specified"}</dd>
            <dt>Coordinates</dt>
            <dd>
              {row.latitude.toFixed(5)}, {row.longitude.toFixed(5)}
            </dd>
            {row.notes && (
              <>
                <dt>Notes</dt>
                <dd>{row.notes}</dd>
              </>
            )}
          </dl>
          {url && (
            <a className="button" href={url}>
              View published location ↗
            </a>
          )}
          {revise && (
            <button
              className="button"
              onClick={() => {
                close();
                onRevise();
              }}
            >
              Revise reading
            </button>
          )}
        </div>
      </dialog>
    </article>
  );
}
