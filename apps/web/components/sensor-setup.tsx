import { useState, type FormEvent } from "react";
import type { components } from "@/lib/api.generated";
import s from "./organizations-console.module.css";

type Schema = components["schemas"];
type Setup = Schema["SensorSetup"];

async function request<T>(
  url: string,
  body?: Schema["SensorAssignment"] | Schema["Approval"],
): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await res.json();
  if (!res.ok)
    throw Error(
      data?.error?.message ?? data?.error ?? "Could not update this device.",
    );
  return data;
}

export function SensorSetup({
  org,
  device,
  reload,
}: {
  org: string;
  device: Schema["DeviceSummary"];
  reload: () => Promise<void>;
}) {
  const [setup, setSetup] = useState<Setup>();
  const [target, setTarget] = useState(device.venueId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [published, setPublished] = useState<string>();
  const url = `/api/organizations/${org}/devices/${device.id}/assignment`;
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setPublished(undefined);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not reach the sensor service.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setSetup(await request<Setup>(url));
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const time = form.get("time");
    void run(async () => {
      const result = await request<Schema["AssignedVenue"]>(url, {
        previousVenueId: device.venueId,
        autoPublish: form.has("publish"),
        ...(time ? { effectiveAt: new Date(String(time)).toISOString() } : {}),
        ...(target
          ? { venueId: target }
          : {
              name: String(form.get("name")),
              latitude: Number(form.get("lat")),
              longitude: Number(form.get("lng")),
            }),
      });
      setTarget(result.venueId);
      setSetup(undefined);
      await reload();
      setNotice("Venue saved. You can send a reading now.");
    });
  }
  function publish(item: Setup["pending"][number]) {
    void run(async () => {
      await request(`/api/measurements/${item.id}/approval`, {
        deviceId: device.id,
        observedAt: item.observedAt,
      });
      setPublished(item.venueId);
      setNotice(`Published at ${item.venueName}.`);
      await refresh();
    });
  }
  return (
    <>
      <button
        type="button"
        className={s.secondaryButton}
        disabled={busy}
        aria-expanded={!!setup}
        onClick={() => {
          if (setup) {
            setSetup(undefined);
            setError("");
            setNotice("");
          } else {
            setTarget(device.venueId ?? "");
            void run(refresh);
          }
        }}
      >
        {setup
          ? "Close setup"
          : device.venueId
            ? "Manage sensor"
            : "Assign venue"}
      </button>
      {error && (
        <div className={s.alert} role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className={s.sensorNotice} role="status">
          {notice} {published && <a href={`/map/${published}`}>View on map</a>}
        </div>
      )}
      {setup && (
        <div className={s.sensor}>
          {device.venueId && (
            <>
              <div className={s.inlineRow}>
                <strong>Awaiting publication</strong>
                <button
                  type="button"
                  className={s.secondaryButton}
                  disabled={busy}
                  onClick={() => void run(refresh)}
                >
                  Refresh readings
                </button>
              </div>
              {!setup.pending.length && (
                <p className={s.muted}>No readings waiting for review.</p>
              )}
              {setup.pending.map((item) => (
                <div key={item.id + item.observedAt} className={s.inlineRow}>
                  <span>
                    <strong>{item.co2} ppm</strong> · {item.venueName}
                    <br />
                    {new Date(item.observedAt).toLocaleString()}
                    {item.temperature != null &&
                      " · " + item.temperature + " °C"}
                    {item.humidity != null && " · " + item.humidity + "% RH"}
                    {item.pm25 != null && " · PM₂.₅ " + item.pm25 + " µg/m³"}
                  </span>
                  <button
                    type="button"
                    className={s.primaryButton}
                    disabled={busy}
                    onClick={() => publish(item)}
                  >
                    Publish reading
                  </button>
                </div>
              ))}
              {setup.pending.length === 10 && (
                <p>
                  Showing the 10 most recent. Publish to see earlier readings.
                </p>
              )}
              <hr className={s.divider} />
            </>
          )}
          <form className={s.form} onSubmit={save}>
            <strong>
              {device.venueId
                ? "Move sensor or change publication"
                : "Where is this sensor?"}
            </strong>
            {setup.venues.length > 0 && (
              <label className={s.field}>
                Public venue
                <select
                  value={target}
                  className={s.select}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  <option value="">Create a public venue</option>
                  {setup.venues.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.latitude.toFixed(4)},{" "}
                      {v.longitude.toFixed(4)})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!target && (
              <>
                <p className={s.muted}>
                  The venue name and coordinates will be public. Only add a
                  location you have permission to share.
                </p>
                <label className={s.field}>
                  Venue name
                  <input
                    className={s.input}
                    name="name"
                    minLength={2}
                    maxLength={120}
                    required
                  />
                </label>
                <div className={s.row}>
                  <label className={s.field}>
                    Latitude
                    <input
                      className={s.input}
                      name="lat"
                      type="number"
                      step="any"
                      min="-85.051128"
                      max="85.051128"
                      required
                    />
                  </label>
                  <label className={s.field}>
                    Longitude
                    <input
                      className={s.input}
                      name="lng"
                      type="number"
                      step="any"
                      min="-180"
                      max="180"
                      required
                    />
                  </label>
                </div>
              </>
            )}
            <label className={s.field}>
              Start time (local, optional)
              <input
                className={s.input}
                name="time"
                type="datetime-local"
                step="1"
              />
            </label>
            <p className={s.muted}>
              Leave blank to start now. Earlier readings stay at their original
              venue.
            </p>
            <label>
              <input
                type="checkbox"
                name="publish"
                defaultChecked={device.autoPublish && !!device.venueId}
              />{" "}
              Publish new readings automatically
            </label>
            <p className={s.muted}>
              Leave unchecked to review each reading here before it appears on
              the map.
            </p>
            <div>
              <button className={s.primaryButton} disabled={busy}>
                {device.venueId ? "Save changes" : "Save venue"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
