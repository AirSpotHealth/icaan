import type { components } from "@/lib/api.generated";
import { ObservationTime } from "./observation-time";
export function SubmissionReading({
  row,
  onRevise,
}: {
  row: components["schemas"]["Submission"];
  onRevise?: () => void;
}) {
  const status =
    row.status === "pending"
      ? "Awaiting review"
      : row.status === "published"
        ? "Published"
        : "Not published";
  return (
    <article className="reading-row">
      <div className="reading-row-main">
        <div className="reading-place">
          <h2>{row.name}</h2>
          {row.address && <p>{row.address}</p>}
        </div>
        <ObservationTime className="reading-date" value={row.observedAt} />
        <p className="reading-number">
          {row.co2 != null ? (
            <>
              {row.co2.toLocaleString()}
              <small>ppm CO₂</small>
            </>
          ) : row.pm25 != null ? (
            <>
              {row.pm25.toLocaleString()}
              <small>µg/m³ PM₂.₅</small>
            </>
          ) : row.temperature != null ? (
            <>
              {row.temperature}
              <small>°C</small>
            </>
          ) : row.humidity != null ? (
            <>
              {row.humidity}
              <small>% RH</small>
            </>
          ) : (
            <small>Reading</small>
          )}
        </p>
        <p className="reading-status" data-status={row.status}>
          {status}
        </p>
      </div>
      {(row.reviewNote || row.status === "rejected") && (
        <div className="reading-feedback">
          <p>
            <strong>
              {row.reviewNote ? "Reviewer feedback" : "Not published"}
            </strong>
            {row.reviewNote ||
              "This reading wasn’t published. Check its details before sending a revision."}
          </p>
          {row.status === "rejected" &&
            (row.revisedById ? (
              <span className="muted">Revision submitted</span>
            ) : onRevise ? (
              <button className="text-button" onClick={onRevise}>
                Revise reading
              </button>
            ) : null)}
        </div>
      )}
      <div className="reading-row-bottom">
        <details>
          <summary>Measurement details</summary>
          <dl className="submission-facts">
            <div>
              <dt>Instrument</dt>
              <dd>{row.instrument || "Not specified"}</dd>
            </div>
            <div>
              <dt>Location</dt>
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
          {row.notes && <p className="submission-note">{row.notes}</p>}
          <p className="muted">Reference: {row.id}</p>
        </details>
        {row.status === "published" && row.publishedVenueId && (
          <a href={`/venues/${row.publishedVenueId}`}>
            View published location ↗
          </a>
        )}
      </div>
    </article>
  );
}
