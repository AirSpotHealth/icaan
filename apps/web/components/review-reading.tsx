import type { components } from "@/lib/api.generated";
import { ObservationTime } from "./observation-time";
import { getPlaceTypeLabel } from "@/lib/place-types";
export type ReviewItem = components["schemas"]["ReviewItem"];
export type ReviewDraft = {
  note: string;
  checked: boolean;
  matchChoice?: string;
};
export function ReviewReading({
  row,
  draft,
  busy,
  error,
  onDraft,
  onDecide,
}: {
  row: ReviewItem;
  draft: ReviewDraft;
  busy: boolean;
  error: string;
  onDraft: (draft: ReviewDraft) => void;
  onDecide: (decision: "published" | "rejected") => void;
}) {
  return (
    <article
      className="review-reading"
      aria-labelledby="reading-title"
      aria-busy={busy}
    >
      <header>
        <p className="muted">
          {row.venueId ? "Existing location" : "New location"}
          {row.isAnonymous
            ? " · Guest submission"
            : row.submitterUsername
              ? ` · @${row.submitterUsername}`
              : ""}
          {row.deviceVerified
            ? ` · Verified device${row.handoffOrgName ? ` (${row.handoffOrgName})` : ""}`
            : ""}
        </p>
        <h2 id="reading-title" tabIndex={-1}>
          {row.name}
        </h2>
        <p>{row.address || "No address supplied"}</p>
        {row.venueId && (
          <a href={`/venues/${row.venueId}`} target="_blank" rel="noopener">
            View location history{" "}
            <span className="sr-only">(opens in a new tab)</span>↗
          </a>
        )}
      </header>
      <div className="review-measurement">
        <p>
          {row.co2 != null ? (
            <>
              <strong>{row.co2.toLocaleString()}</strong> <span>ppm CO₂</span>
            </>
          ) : row.pm25 != null ? (
            <>
              <strong>{row.pm25.toLocaleString()}</strong>{" "}
              <span>µg/m³ PM₂.₅</span>
            </>
          ) : row.temperature != null ? (
            <>
              <strong>{row.temperature}</strong> <span>°C</span>
            </>
          ) : row.humidity != null ? (
            <>
              <strong>{row.humidity}</strong> <span>% RH</span>
            </>
          ) : (
            <span>Measurement</span>
          )}
        </p>
        <p>
          <span>Observed</span>
          <ObservationTime value={row.observedAt} />
        </p>
      </div>
      <dl className="review-facts">
        {row.placeType && (
          <div>
            <dt>Category</dt>
            <dd>{getPlaceTypeLabel(row.placeType)}</dd>
          </div>
        )}
        <div>
          <dt>Sensor</dt>
          <dd>{row.instrument || "Not supplied"}</dd>
        </div>
        <div>
          <dt>Coordinates</dt>
          <dd>
            {row.latitude.toFixed(5)}, {row.longitude.toFixed(5)}
          </dd>
        </div>
        {row.temperature != null && (
          <div>
            <dt>Temperature</dt>
            <dd>{row.temperature} °C</dd>
          </div>
        )}
        {row.humidity != null && (
          <div>
            <dt>Humidity</dt>
            <dd>{row.humidity}%</dd>
          </div>
        )}
        {row.pm25 != null && (
          <div>
            <dt>PM₂.₅</dt>
            <dd>{row.pm25} µg/m³</dd>
          </div>
        )}
      </dl>
      {row.photoId && (
        <div style={{ marginBottom: "1rem" }}>
          <h3 style={{ marginBottom: "0.4rem" }}>Attached monitor photo</h3>
          <a href={`/api/photos/${row.photoId}`} target="_blank" rel="noopener">
            <img
              src={`/api/photos/${row.photoId}`}
              alt="Submitted monitor photo"
              style={{
                maxWidth: "100%",
                maxHeight: 280,
                borderRadius: 10,
                border: "1px solid #cbd5e1",
                objectFit: "contain",
              }}
            />
          </a>
        </div>
      )}
      {row.notes && (
        <div className="review-contributor-note">
          <h3>Contributor’s note</h3>
          <p>{row.notes}</p>
        </div>
      )}
      {row.revisesId && (
        <div className="review-contributor-note">
          <h3>Resubmitted after feedback</h3>
          <p>
            {row.priorReviewNote ||
              "The contributor revised a declined reading."}
          </p>
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onDecide("published");
        }}
      >
        {Boolean(row.candidates?.length) && (
          <label>
            Match this reading to a location
            <select
              value={draft.matchChoice ?? ""}
              disabled={busy}
              onChange={(event) =>
                onDraft({
                  ...draft,
                  matchChoice: event.target.value,
                  checked: false,
                })
              }
            >
              <option value="">Choose a location</option>
              {row.candidates?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.address} · {Math.round(c.metres)} m
                </option>
              ))}
              <option value="new">Create a separate location</option>
            </select>
          </label>
        )}
        <label htmlFor="review-feedback">Feedback to contributor</label>
        <p id="feedback-help" className="muted">
          Required when declining. Sent to the contributor, never shown on the
          map.
        </p>
        <textarea
          id="review-feedback"
          aria-describedby="feedback-help"
          value={draft.note}
          maxLength={1000}
          disabled={busy}
          onChange={(e) => onDraft({ ...draft, note: e.target.value })}
          rows={3}
        />
        <label className="review-check">
          <input
            type="checkbox"
            checked={draft.checked}
            disabled={busy}
            onChange={(e) => onDraft({ ...draft, checked: e.target.checked })}
          />
          I checked the location, time and measurement.
        </label>
        {error && (
          <p className="review-error" role="alert">
            {error}
          </p>
        )}
        <div className="review-actions">
          <button
            type="submit"
            className="button"
            disabled={
              busy ||
              !draft.checked ||
              Boolean(row.candidates?.length && !draft.matchChoice)
            }
          >
            {busy ? "Saving…" : "Publish reading"}
          </button>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => onDecide("rejected")}
          >
            Decline with feedback
          </button>
        </div>
      </form>
    </article>
  );
}
