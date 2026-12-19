import { describe, expect, it } from "vitest";
import { parseEncryptedHandoffHash, parseOpenHandoffParams } from "./handoff";

describe("open and encrypted handoff parsing", () => {
  it("parses plain open multi-metric prefill URLs for any monitor", () => {
    const prefill = parseOpenHandoffParams(
      "?co2=742&temp=21.5&humidity=48&pm25=4.2&instrument=Aranet4&lat=-33.8688&lng=151.2093",
    );
    expect(prefill).toEqual({
      co2: 742,
      temperature: 21.5,
      humidity: 48,
      pm25: 4.2,
      instrument: "Aranet4",
      latitude: -33.8688,
      longitude: 151.2093,
      verified: false,
    });
  });

  it("ignores out-of-range values and returns null when no valid metrics exist", () => {
    expect(parseOpenHandoffParams("?co2=-5&pm25=999999")).toBeNull();
    expect(parseOpenHandoffParams("?lat=-33.8&lng=151.2")).toBeNull();
  });

  it("detects AirSpot/org encrypted kid hash handoffs", () => {
    const enc = parseEncryptedHandoffHash(
      "#kid=hk_demo123&deviceId=encDev&co2=encCo2&records=gzRec&ts=encTs",
    );
    expect(enc).toEqual({
      kid: "hk_demo123",
      encryptedDeviceId: "encDev",
      encryptedCo2: "encCo2",
      compressedRecords: "gzRec",
      timestamp: "encTs",
    });
    expect(
      parseOpenHandoffParams("#kid=hk_demo123&deviceId=encDev&co2=encCo2"),
    ).toBeNull();
  });
});
