const dateFormatter = new Intl.DateTimeFormat("en-AU", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const timeFormatter = new Intl.DateTimeFormat("en-AU", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/** Explicit UTC keeps server/client rendering and cross-region review consistent. */
export function ObservationTime({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  const date = new Date(value);
  return (
    <time className={`observation-time ${className}`} dateTime={value}>
      <span>{dateFormatter.format(date)}</span>{" "}
      <small>{timeFormatter.format(date)} UTC</small>
    </time>
  );
}
