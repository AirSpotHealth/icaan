import { isPlaceType, type PlaceType } from "./place-types";

export type SelectedPlace = {
  name: string;
  address?: string;
  latitude: number;
  longitude: number;
  id?: string;
  placeType?: PlaceType;
};
export function contributionURL(place: SelectedPlace) {
  const query = new URLSearchParams({
    lat: String(place.latitude),
    lng: String(place.longitude),
    name: place.name,
  });
  if (place.address) query.set("address", place.address);
  if (place.id) query.set("venue", place.id);
  if (place.placeType) query.set("placeType", place.placeType);
  return `/contribute?${query}`;
}
export function selectedPlace(
  params: Record<string, string | string[] | undefined>,
): SelectedPlace | undefined {
  if (
    typeof params.lat !== "string" ||
    typeof params.lng !== "string" ||
    !params.lat.trim() ||
    !params.lng.trim()
  )
    return;
  const latitude = Number(params.lat),
    longitude = Number(params.lng);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return;
  return {
    latitude,
    longitude,
    name: typeof params.name === "string" ? params.name.slice(0, 160) : "",
    address:
      typeof params.address === "string" ? params.address.slice(0, 300) : "",
    id:
      typeof params.venue === "string" && /^[a-f0-9-]{36}$/i.test(params.venue)
        ? params.venue
        : undefined,
    placeType:
      typeof params.placeType === "string" && isPlaceType(params.placeType)
        ? params.placeType
        : undefined,
  };
}
