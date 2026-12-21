"use client";
import { startTransition, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { VenueDetail } from "@/lib/api";
import type { HistoryMetric } from "@/lib/history-metrics";
import { History } from "./history";
import styles from "@/app/venues/[id]/venue.module.css";
import { contributionURL } from "@/lib/contribution";
import { ReadingDialog } from "./reading-dialog";
import { UIIcon } from "./ui-icon";
import { ShareLocation } from "./share-location";

export function VenueOverview({
  place,
  metric,
  children,
}: {
  place: VenueDetail;
  metric: HistoryMetric;
  children: ReactNode;
}) {
  const historyAnchor = place.observedAt ?? place.summaryHour;
  const router = useRouter();
  const [historyRevision, setHistoryRevision] = useState(0);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLAnchorElement>(null);
  return (
    <>
      <header className="venue-heading">
        <div>
          <h1>{place.name}</h1>
          {place.address && <p>{place.address}</p>}
        </div>
        <div className="venue-actions">
          <a
            ref={trigger}
            className="button"
            href={contributionURL(place)}
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              setOpen(true);
            }}
          >
            <UIIcon name="plus" /> Add a reading here
          </a>
          {place.id && <ShareLocation id={place.id} name={place.name} />}
          {open && (
            <ReadingDialog
              place={place}
              onSaved={(_, published) => {
                if (!published) return;
                // Late samples update history even when the latest reading is unchanged.
                startTransition(() => {
                  router.refresh();
                  setHistoryRevision((n) => n + 1);
                });
              }}
              onClose={() => {
                setOpen(false);
                requestAnimationFrame(() => trigger.current?.focus());
              }}
            />
          )}
        </div>
      </header>
      <div className={styles.measurements}>
        {children}
        {historyAnchor && (
          <div className={styles.history}>
            <History
              key={metric}
              initialMetric={metric}
              id={place.id}
              observedAt={historyAnchor}
              revision={historyRevision}
            />
          </div>
        )}
      </div>
    </>
  );
}
