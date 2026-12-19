"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./reading-dialog.module.css";
import { UIIcon } from "./ui-icon";
import { ReadingSignIn } from "./reading-sign-in";
import type { SelectedPlace } from "@/lib/contribution";
import type { components } from "@/lib/api.generated";

import type { HandoffPrefill } from "@/lib/handoff";
import { prepareMonitorPhoto } from "@/lib/photo";
import { PLACE_TYPES, isPlaceType, type PlaceType } from "@/lib/place-types";
type Submission = components["schemas"]["Submission"];
function localInputTime(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
}
export function ReadingDialog({
  place,
  onClose,
  revision,
  handoff,
  onSaved,
}: {
  place: SelectedPlace;
  onClose: () => void;
  revision?: Submission;
  handoff?: HandoffPrefill | null;
  onSaved?: (id: string, published: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const readingInput = useRef<HTMLInputElement>(null);
  const [co2, setCO2] = useState(
    revision?.co2 != null
      ? String(revision.co2)
      : handoff?.co2 != null
        ? String(handoff.co2)
        : "",
  );
  const [metrics, setMetrics] = useState({
    temperature:
      revision?.temperature != null
        ? String(revision.temperature)
        : handoff?.temperature != null
          ? String(handoff.temperature)
          : "",
    humidity:
      revision?.humidity != null
        ? String(revision.humidity)
        : handoff?.humidity != null
          ? String(handoff.humidity)
          : "",
    pm25:
      revision?.pm25 != null
        ? String(revision.pm25)
        : handoff?.pm25 != null
          ? String(handoff.pm25)
          : "",
  });
  const [name, setName] = useState(
    revision?.name ?? handoff?.name ?? place.name,
  );
  const [placeType, setPlaceType] = useState<PlaceType | "">(
    isPlaceType(revision?.placeType)
      ? revision.placeType
      : isPlaceType(place.placeType)
        ? place.placeType
        : "",
  );
  const [editingName, setEditingName] = useState(
    !(place.name || handoff?.name),
  );
  const [time, setTime] = useState("");
  const originalTime = useRef("");
  const [instrument, setInstrument] = useState(
    revision?.instrument ?? handoff?.instrument ?? "",
  );
  const [notes, setNotes] = useState(revision?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [signInTitle, setSignInTitle] = useState("Sign in");
  const [saved, setSaved] = useState(false);
  const [savedAsGuest, setSavedAsGuest] = useState(false);
  const [publishedLive, setPublishedLive] = useState(false);
  const [photo, setPhoto] = useState<{
    blob: Blob;
    contentType: "image/jpeg";
    previewUrl: string;
  } | null>(null);
  const pending = useRef<components["schemas"]["SubmissionInput"] | null>(null);
  useEffect(() => {
    const el = dialog.current;
    // The local control only shows seconds. Keep the exact instant for
    // unchanged readings, including rapid consecutive samples and retries.
    originalTime.current =
      revision?.observedAt ?? handoff?.observedAt ?? new Date().toISOString();
    setTime(localInputTime(originalTime.current));
    el?.showModal();
    // React autofocus runs before a newly mounted dialog is shown.
    readingInput.current?.focus({ preventScroll: true });
    return () => el?.close();
  }, []);
  function changed() {
    pending.current = null;
    photoKey.current = null;
    setError("");
  }
  const [photoFailed, setPhotoFailed] = useState(false);
  const [photoDelay, setPhotoDelay] = useState(0);
  const [photoRetried, setPhotoRetried] = useState(false);
  useEffect(() => {
    if (!photoDelay) return;
    const timer = window.setTimeout(() => setPhotoDelay(0), photoDelay * 1000);
    return () => window.clearTimeout(timer);
  }, [photoDelay]);
  const photoKey = useRef<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [publishedVenue, setPublishedVenue] = useState("");
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo.previewUrl);
    },
    [photo],
  );
  async function uploadPhoto(id: string, guest = false) {
    if (!photo) return;
    const response = await fetch(`/api/submissions/${id}/photo`, {
      method: "POST",
      headers: {
        "Content-Type": photo.contentType,
        ...(guest && photoKey.current
          ? { "X-Photo-Key": photoKey.current }
          : {}),
      },
      body: photo.blob,
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (response?.status === 429)
      setPhotoDelay(
        Math.min(
          60,
          Math.max(1, Number(response.headers.get("Retry-After")) || 60),
        ),
      );
    setPhotoFailed(!response?.ok);
  }
  async function retryPhoto() {
    if (busy || photoDelay || !pending.current) return;
    setBusy(true);
    try {
      await uploadPhoto(pending.current.id, savedAsGuest);
      setPhotoRetried(true);
    } finally {
      setBusy(false);
    }
  }
  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if ((e && busy) || processing) return;
    if (
      co2.trim() === "" &&
      metrics.temperature.trim() === "" &&
      metrics.humidity.trim() === "" &&
      metrics.pm25.trim() === ""
    ) {
      setError(
        "Enter at least one measurement (CO₂, temperature, humidity, or PM₂.₅).",
      );
      return;
    }
    setBusy(true);
    setError("");
    pending.current ??= {
      id: crypto.randomUUID(),
      ...(revision ? { revisesId: revision.id } : {}),
      name: name.trim() || "Pinned location",
      address: place.address ?? "",
      ...(placeType !== "" ? { placeType } : {}),
      ...(place.id ? { venueId: place.id } : {}),
      latitude: place.latitude,
      longitude: place.longitude,
      ...(co2.trim() !== "" ? { co2: Number(co2) } : {}),
      ...(metrics.temperature !== ""
        ? { temperature: Number(metrics.temperature) }
        : {}),
      ...(metrics.humidity !== ""
        ? { humidity: Number(metrics.humidity) }
        : {}),
      ...(metrics.pm25 !== "" ? { pm25: Number(metrics.pm25) } : {}),
      observedAt:
        originalTime.current && time === localInputTime(originalTime.current)
          ? originalTime.current
          : time
            ? new Date(time).toISOString()
            : new Date().toISOString(),
      instrument,
      notes,
    };
    const submitted = pending.current;
    try {
      const r = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submitted),
      });
      const result = await r.json();
      if (r.status === 401) {
        setNeedsSignIn(true);
        return;
      }
      if (!r.ok)
        throw Error(result.error ?? "Could not submit. Please try again.");
      await uploadPhoto(submitted.id);
      setPublishedLive(result.status === "published");
      setPublishedVenue(result.publishedVenueId ?? "");
      setSaved(true);
      onSaved?.(submitted.id, result.status === "published");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not submit. Please retry.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function submitAsGuest() {
    setBusy(true);
    setError("");
    const base = pending.current;
    if (!base) {
      setBusy(false);
      setNeedsSignIn(false);
      setError("Check your reading before submitting.");
      return;
    }
    try {
      photoKey.current ??= crypto.randomUUID();
      const response = await fetch("/api/submissions/guest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Photo-Key": photoKey.current,
        },
        body: JSON.stringify({
          ...base,
          ...(handoff?.handoffToken
            ? { handoffToken: handoff.handoffToken }
            : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw Error(data.error ?? "Could not save your guest reading.");
      }
      await uploadPhoto(base.id, true);
      setNeedsSignIn(false);
      setSavedAsGuest(true);
      setPublishedLive(data.status === "published");
      setPublishedVenue(data.publishedVenueId ?? "");
      setSaved(true);
      onSaved?.(base.id, data.status === "published");
    } catch (e) {
      setNeedsSignIn(false);
      setError(
        e instanceof Error
          ? e.message
          : "Could not save your guest reading. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className={`reading-dialog ${styles.dialog}`}
      aria-labelledby="reading-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header>
        <h2 id="reading-title">
          {saved
            ? revision
              ? "Revision submitted"
              : "Reading submitted"
            : needsSignIn
              ? signInTitle
              : revision
                ? "Revise reading"
                : "Add reading"}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close reading dialog"
          disabled={busy}
          onClick={onClose}
        >
          <UIIcon name="close" />
        </button>
      </header>
      {saved ? (
        <div className="dialog-content reading-success">
          <p>
            {publishedLive
              ? "Your reading has been published to the map."
              : savedAsGuest
                ? "Your guest reading is pending review. It will appear on the map after approval."
                : "Your reading is pending review. It will appear on the map only after approval."}
          </p>
          {photoFailed && (
            <div>
              <p role="alert">
                Your reading is saved. We couldn’t confirm the photo upload.
                {photoDelay > 0 && " Please wait a minute before retrying."}
              </p>
              <button
                type="button"
                className="text-button"
                disabled={busy || photoDelay > 0}
                onClick={retryPhoto}
              >
                {busy ? "Uploading…" : "Retry photo"}
              </button>
            </div>
          )}
          {!photoFailed && photoRetried && <p role="status">Photo attached.</p>}
          <div className="reading-success-actions">
            {publishedLive && publishedVenue ? (
              <a href={"/venues/" + publishedVenue}>
                View location <UIIcon name="arrowRight" />
              </a>
            ) : (
              !savedAsGuest && (
                <a href="/my-readings">
                  View my readings <UIIcon name="arrowRight" />
                </a>
              )
            )}
            <button className="button" disabled={busy} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : needsSignIn ? (
        <ReadingSignIn
          onTitleChange={setSignInTitle}
          busy={busy}
          onBusy={setBusy}
          onBack={() => setNeedsSignIn(false)}
          onGuestSubmit={!revision ? submitAsGuest : undefined}
          onSignedIn={async () => {
            setNeedsSignIn(false);
            await submit();
          }}
        />
      ) : (
        <form onSubmit={submit} className={`dialog-content ${styles.form}`}>
          <div className={styles.body}>
            <fieldset className={styles.fields} disabled={busy || processing}>
              {handoff?.verified && (
                <div
                  role="status"
                  style={{
                    padding: "0.45rem 0.7rem",
                    borderRadius: "8px",
                    background: "#ecfdf5",
                    color: "#065f46",
                    fontSize: "0.85rem",
                    marginBottom: "0.5rem",
                  }}
                >
                  <strong>Verified device reading</strong>
                  {handoff.orgName ? ` · ${handoff.orgName}` : ""}
                </div>
              )}
              {revision?.reviewNote && (
                <div className={styles.feedback}>
                  <strong>Reviewer feedback</strong>
                  <p>{revision.reviewNote}</p>
                </div>
              )}
              <div className="dialog-location">
                <UIIcon name="pin" />
                <div>
                  <strong>{name.trim() || "Pinned location"}</strong>
                  {place.address && <span>{place.address}</span>}
                  {place.id && (
                    <a href={`/venues/${place.id}`}>
                      View readings and history →
                    </a>
                  )}
                </div>
                {place.name && (
                  <button
                    type="button"
                    className="reading-edit-place"
                    aria-expanded={editingName}
                    aria-controls="reading-place-name"
                    onClick={() => setEditingName(!editingName)}
                  >
                    {editingName ? "Done" : "Edit"}
                    <span className="sr-only"> place name</span>
                  </button>
                )}
              </div>
              <div id="reading-place-name" hidden={!editingName}>
                <label className="reading-place-name">
                  Place / room name <span>Optional</span>
                  <input
                    maxLength={160}
                    placeholder="e.g. Library, upstairs reading room"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      changed();
                    }}
                  />
                </label>
              </div>
              <fieldset className={styles.metrics}>
                <legend>Enter one or more measurements</legend>
                {(
                  [
                    ["co2", "CO₂", "ppm", 0, 100000],
                    ["pm25", "PM₂.₅", "µg/m³", 0, 10000],
                    ["temperature", "Temperature", "°C", -80, 100],
                    ["humidity", "Humidity", "%", 0, 100],
                  ] as const
                ).map(([key, label, unit, min, max]) => (
                  <label key={key}>
                    {label}
                    <span className={styles.value}>
                      <input
                        ref={key === "co2" ? readingInput : undefined}
                        autoFocus={key === "co2"}
                        aria-label={key === "co2" ? "CO₂ reading" : label}
                        aria-describedby={"unit-" + key}
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min={min}
                        max={max}
                        placeholder="–"
                        value={key === "co2" ? co2 : metrics[key]}
                        onChange={(e) => {
                          if (key === "co2") setCO2(e.target.value);
                          else
                            setMetrics({ ...metrics, [key]: e.target.value });
                          changed();
                        }}
                      />
                      <span id={"unit-" + key}>{unit}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className={styles.category}>
                Place category
                <select
                  aria-label="Place category"
                  value={placeType}
                  onChange={(e) => {
                    setPlaceType(
                      isPlaceType(e.target.value) ? e.target.value : "",
                    );
                    changed();
                  }}
                >
                  <option value="">Optional</option>
                  {PLACE_TYPES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <details className="reading-time">
                <summary>
                  Observation time
                  <span>
                    {time
                      ? new Date(time).toLocaleString(undefined, {
                          day: "numeric",
                          month: "short",
                          hour: "numeric",
                          minute: "2-digit",
                        })
                      : "Now"}
                  </span>
                </summary>
                <label>
                  Time <span>Your local time</span>
                  <input
                    aria-label="Observation time"
                    type="datetime-local"
                    step="1"
                    value={time}
                    onChange={(e) => {
                      setTime(e.target.value);
                      changed();
                    }}
                  />
                </label>
              </details>
              <details className="reading-extras">
                <summary>
                  Add details <span>Sensor, photo &amp; notes</span>
                </summary>
                <div
                  className={styles.monitors}
                  role="group"
                  aria-label="Common monitors"
                >
                  {[
                    "AirSpot",
                    "Aranet4",
                    "Inkbird",
                    "AirValent",
                    "Vitalight",
                    "Qingping",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setInstrument(preset);
                        changed();
                      }}
                      aria-pressed={instrument === preset}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <label>
                  Sensor used
                  <input
                    maxLength={160}
                    placeholder="Brand or model"
                    value={instrument}
                    onChange={(e) => {
                      setInstrument(e.target.value);
                      changed();
                    }}
                  />
                </label>
                <label>
                  Notes
                  <textarea
                    maxLength={1000}
                    rows={2}
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      changed();
                    }}
                  />
                </label>
                <label>
                  Monitor photo <span>Optional · EXIF stripped</span>
                  <input
                    type="file"
                    disabled={processing || busy}
                    accept="image/jpeg,image/png,image/webp"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setProcessing(true);
                      setPhoto(null);
                      e.target.value = "";
                      setError("");
                      try {
                        const prepared = await prepareMonitorPhoto(file);
                        setPhoto(prepared);
                      } catch (err) {
                        setError(
                          err instanceof Error
                            ? err.message
                            : "Could not read photo.",
                        );
                      } finally {
                        setProcessing(false);
                      }
                    }}
                  />
                </label>
                {photo && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.6rem",
                    }}
                  >
                    <img
                      src={photo.previewUrl}
                      alt="Monitor photo preview"
                      style={{
                        width: 64,
                        height: 64,
                        objectFit: "cover",
                        borderRadius: 8,
                        border: "1px solid #cbd5e1",
                      }}
                    />
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setPhoto(null);
                      }}
                    >
                      Remove photo
                    </button>
                  </div>
                )}
              </details>
            </fieldset>
          </div>
          <div className={styles.actions}>
            {!revision && (
              <p className={styles.disclosure}>
                The location and readings may appear on the public map
                immediately. Photos and notes stay private.
              </p>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}{" "}
              </p>
            )}
            <button
              className="button submit-reading"
              disabled={busy || processing}
            >
              {processing
                ? "Preparing photo…"
                : busy
                  ? "Submitting…"
                  : revision
                    ? "Resubmit for review"
                    : "Submit reading"}
              {!busy && <UIIcon name="arrowRight" />}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
