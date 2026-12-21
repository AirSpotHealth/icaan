import type { VenueDetail } from "@/lib/api";

export function ReadingCredit({ credit }: { credit: VenueDetail["credit"] }) {
  if (!credit) return null;
  const others = credit.venueSources.filter(
    (name) => name !== credit.originalSource,
  );
  return (
    <div
      className="reading-credit"
      aria-label="Reading attribution"
      role="group"
    >
      {credit.originalSource && (
        <>
          <div>
            Source <b>{credit.originalSource}</b> · {credit.method}
          </div>
          {credit.contributor !== credit.originalSource && (
            <div>Contributed by {credit.contributor}</div>
          )}
          {credit.license && <div>{credit.license}</div>}
        </>
      )}
      {others.length > 0 && (
        <div>
          {credit.originalSource
            ? "Other sources at this venue"
            : "Previous sources at this venue"}{" "}
          · {others.join(", ")}
        </div>
      )}
    </div>
  );
}
