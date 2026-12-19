import type { ExpressionSpecification } from "mapbox-gl";
import type { HistoryMetric } from "./history-metrics";

export type AirQualityLevel = "good" | "moderate" | "poor" | "very-poor" | "neutral";

export type AirQualityBand = {
  level: AirQualityLevel;
  label: string;
  shortLabel: string;
  color: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  /** 0..100 position along the visual scale bar, when applicable. */
  percent?: number;
};

export const AIR_QUALITY_COLORS = {
  good: "#10b981",
  moderate: "#f59e0b",
  poor: "#ef4444",
  veryPoor: "#dc2626",
  neutral: "#0f766e",
  cluster: "#0f172a",
} as const;

export function getAirQualityBand(
  metric: HistoryMetric,
  value: number,
): AirQualityBand {
  if (metric === "co2") {
    const percent = Math.max(4, Math.min(98, ((value - 400) / 1400) * 100));
    if (value <= 800) {
      return {
        level: "good",
        label: "Good air quality",
        shortLabel: "Good",
        color: AIR_QUALITY_COLORS.good,
        textColor: "#047857",
        bgColor: "#ecfdf5",
        borderColor: "#a7f3d0",
        percent,
      };
    }
    if (value <= 1000) {
      return {
        level: "moderate",
        label: "Moderate ventilation",
        shortLabel: "Moderate",
        color: AIR_QUALITY_COLORS.moderate,
        textColor: "#b45309",
        bgColor: "#fffbeb",
        borderColor: "#fde68a",
        percent,
      };
    }
    if (value <= 1500) {
      return {
        level: "poor",
        label: "Elevated CO₂",
        shortLabel: "Elevated",
        color: AIR_QUALITY_COLORS.poor,
        textColor: "#b91c1c",
        bgColor: "#fef2f2",
        borderColor: "#fecaca",
        percent,
      };
    }
    return {
      level: "very-poor",
      label: "High CO₂",
      shortLabel: "High",
      color: AIR_QUALITY_COLORS.veryPoor,
      textColor: "#991b1b",
      bgColor: "#fef2f2",
      borderColor: "#fca5a5",
      percent,
    };
  }

  if (metric === "pm25") {
    const percent = Math.max(4, Math.min(98, (value / 55) * 100));
    if (value <= 12) {
      return {
        level: "good",
        label: "Good particle level",
        shortLabel: "Good",
        color: AIR_QUALITY_COLORS.good,
        textColor: "#047857",
        bgColor: "#ecfdf5",
        borderColor: "#a7f3d0",
        percent,
      };
    }
    if (value <= 35) {
      return {
        level: "moderate",
        label: "Moderate particles",
        shortLabel: "Moderate",
        color: AIR_QUALITY_COLORS.moderate,
        textColor: "#b45309",
        bgColor: "#fffbeb",
        borderColor: "#fde68a",
        percent,
      };
    }
    return {
      level: "poor",
      label: "Elevated PM₂.₅",
      shortLabel: "Elevated",
      color: AIR_QUALITY_COLORS.poor,
      textColor: "#b91c1c",
      bgColor: "#fef2f2",
      borderColor: "#fecaca",
      percent,
    };
  }

  return {
    level: "neutral",
    label: metric === "temperature" ? "Temperature" : "Relative humidity",
    shortLabel: metric === "temperature" ? "Temp" : "Humidity",
    color: AIR_QUALITY_COLORS.neutral,
    textColor: "#0f766e",
    bgColor: "#f0fdfa",
    borderColor: "#99f6e4",
  };
}

export function metricPointColor(
  metric: HistoryMetric = "co2",
): ExpressionSpecification {
  const field = metric === "co2" ? "co2" : "value";
  const singleColor: ExpressionSpecification | string =
    metric === "co2"
      ? [
          "case",
          ["has", field],
          [
            "step",
            ["number", ["get", field]],
            AIR_QUALITY_COLORS.good,
            801,
            AIR_QUALITY_COLORS.moderate,
            1001,
            AIR_QUALITY_COLORS.poor,
            1501,
            AIR_QUALITY_COLORS.veryPoor,
          ],
          AIR_QUALITY_COLORS.neutral,
        ]
      : metric === "pm25"
        ? [
            "case",
            ["has", field],
            [
              "step",
              ["number", ["get", field]],
              AIR_QUALITY_COLORS.good,
              12.1,
              AIR_QUALITY_COLORS.moderate,
              35.1,
              AIR_QUALITY_COLORS.poor,
            ],
            AIR_QUALITY_COLORS.neutral,
          ]
        : AIR_QUALITY_COLORS.neutral;

  return [
    "case",
    [">", ["coalesce", ["get", "count"], 1], 1],
    AIR_QUALITY_COLORS.cluster,
    singleColor,
  ];
}
