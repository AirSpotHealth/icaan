import { notFound } from "next/navigation";
import { getPublicVenue } from "@/lib/services/public-venues";
import { locationMapURL } from "@/lib/location-link";
import { SiteHeader } from "@/components/site-header";
import { ReadingReport } from "@/components/reading-report";
import { ReadingCredit } from "@/components/reading-credit";
import { ReadingMetrics } from "@/components/reading-metrics";
import { VenueOverview } from "@/components/venue-actions";
import { getAirQualityBand } from "@/lib/air-quality";
import styles from "./venue.module.css";
async function venue(id: string) {
  const data = await getPublicVenue(id);
  if (!data) notFound();
  return data;
}
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const v = await venue((await params).id);
  return {
    title: `${v.name} · ICAAN`,
    description: `Indoor air measurements at ${v.name}. View observation times and measurement history.`,
  };
}
export default async function VenuePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const v = await venue((await params).id);
  const band = v.co2 == null ? null : getAirQualityBand("co2", v.co2);
  const metric =
    band || v.summaryHour
      ? "co2"
      : v.temperature != null
        ? "temperature"
        : v.humidity != null
          ? "humidity"
          : "pm25";
  return (
    <>
      <SiteHeader />
      <main className={`venue-page ${styles.page}`}>
        <a className="venue-back" href={locationMapURL(v.id)}>
          ← View on map
        </a>
        <VenueOverview place={v} metric={metric}>
          {!v.observedAt ? (
            <p>
              {v.summaryHour ? "Historical summaries only" : "No readings yet"}
            </p>
          ) : (
            <section
              className={styles.latest}
              aria-label="Latest reading"
              style={
                {
                  "--band-color": band?.color,
                  "--band-text": band?.textColor,
                  "--band-bg": band?.bgColor,
                  "--band-border": band?.borderColor,
                } as React.CSSProperties
              }
            >
              <div>
                {band && v.co2 != null ? (
                  <>
                    <div className={styles.latestHead}>
                      <h2>Latest CO₂ reading</h2>
                      <span className={styles.aqPill}>{band.label}</span>
                    </div>
                    <p className={styles.value}>
                      <strong>
                        {Math.round(v.co2).toLocaleString("en-AU")}{" "}
                        <small>ppm</small>
                      </strong>
                    </p>
                    {band.percent !== undefined && (
                      <div className={styles.scale} aria-hidden="true">
                        <div className={styles.scaleTrack}>
                          <span
                            className={styles.scaleMarker}
                            style={{ left: `${band.percent}%` }}
                          />
                        </div>
                        <div className={styles.scaleLabels}>
                          <span>400</span>
                          <span>800</span>
                          <span>1,000</span>
                          <span>1,800+</span>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <h2>Latest measurements</h2>
                )}
              </div>
              <div className="reading-context">
                <span>Measured</span>
                <time dateTime={v.observedAt}>
                  {new Date(v.observedAt).toLocaleDateString("en-AU", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    timeZone: "UTC",
                  })}
                  {" · "}
                  {new Date(v.observedAt).toISOString().slice(11, 16)} UTC
                </time>
                <p>Conditions may have changed since this reading.</p>
              </div>
              <ReadingCredit credit={v.credit} />
              <ReadingMetrics reading={v} />
              <ReadingReport
                key={v.id + ":" + v.revision}
                venueId={v.id}
                revision={v.revision}
              />
            </section>
          )}
        </VenueOverview>
      </main>
    </>
  );
}
