import type { VenueDetail } from "@/lib/api";
import type { HistoryMetric } from "@/lib/history-metrics";
import styles from "./reading-metrics.module.css";

/** All values belong to the same dated observation as the primary measurement. */
export function ReadingMetrics({
  reading,
  primary = "co2",
}: {
  reading: VenueDetail;
  primary?: HistoryMetric;
}) {
  const values = [
    { key: "co2", label: "CO₂", value: reading.co2, unit: "ppm" },
    {
      key: "temperature",
      label: "Temperature",
      value: reading.temperature,
      unit: "°C",
    },
    { key: "humidity", label: "Humidity", value: reading.humidity, unit: "%" },
    { key: "pm25", label: "PM₂.₅", value: reading.pm25, unit: "µg/m³" },
  ].filter(({ key, value }) => key !== primary && value != null);
  if (!values.length) return null;
  return (
    <dl
      className={styles.metrics}
      aria-label="Other measurements from this reading"
    >
      {values.map(({ label, value, unit }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {value!.toLocaleString("en-AU", { maximumFractionDigits: 2 })}{" "}
            <span>{unit}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
