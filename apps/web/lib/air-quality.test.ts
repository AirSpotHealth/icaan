import { describe, expect, it } from "vitest";
import {
  AIR_QUALITY_COLORS,
  getAirQualityBand,
  metricPointColor,
} from "./air-quality";

describe("air-quality bands", () => {
  it("classifies CO2 thresholds consistently with AirSpot bands", () => {
    expect(getAirQualityBand("co2", 420).level).toBe("good");
    expect(getAirQualityBand("co2", 800).level).toBe("good");
    expect(getAirQualityBand("co2", 801).level).toBe("moderate");
    expect(getAirQualityBand("co2", 1000).level).toBe("moderate");
    expect(getAirQualityBand("co2", 1001).level).toBe("poor");
    expect(getAirQualityBand("co2", 1600).level).toBe("very-poor");
  });

  it("classifies PM2.5 thresholds and keeps temperature/humidity neutral", () => {
    expect(getAirQualityBand("pm25", 0).level).toBe("good");
    expect(getAirQualityBand("pm25", 12).level).toBe("good");
    expect(getAirQualityBand("pm25", 20).level).toBe("moderate");
    expect(getAirQualityBand("pm25", 40).level).toBe("poor");
    expect(getAirQualityBand("temperature", 22).level).toBe("neutral");
    expect(getAirQualityBand("humidity", 50).level).toBe("neutral");
  });

  it("produces GPU color expressions that distinguish clusters from single venues", () => {
    const co2Expr = metricPointColor("co2") as unknown[];
    expect(co2Expr[0]).toBe("case");
    expect(co2Expr[2]).toBe(AIR_QUALITY_COLORS.cluster);

    const tempExpr = metricPointColor("temperature") as unknown[];
    expect(tempExpr[3]).toBe(AIR_QUALITY_COLORS.neutral);
  });
});
