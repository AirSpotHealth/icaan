import { expect, it } from "vitest";
import { contributionURL, selectedPlace } from "./contribution";
it("roundtrips selected location without external geocoding", () => {
  const place = {
    name: "Library & café",
    address: "1 Main St",
    latitude: -33.86,
    longitude: 151.2,
  };
  const params = Object.fromEntries(
    new URL(contributionURL(place), "http://localhost").searchParams,
  );
  expect(selectedPlace(params)).toEqual({ ...place, id: undefined });
});
it("rejects invalid or missing map coordinates", () => {
  for (const params of [
    { lat: "", lng: "1" },
    { lat: "91", lng: "1" },
    { lat: "NaN", lng: "1" },
    { lat: "1", lng: "181" },
    {},
  ])
    expect(selectedPlace(params)).toBeUndefined();
});
