import { normalLongitude } from "./api";
import { filterQuery, type MapFilters } from "./map-filters";
import { isPlaceType } from "./place-types";

export type MapCamera = {
  longitude: number;
  latitude: number;
  zoom: number;
  bearing: number;
  pitch: number;
};
export type SharedMapView = { camera: MapCamera; filters: MapFilters };
type ParsedView = { view?: SharedMapView; invalid: boolean };
const fields = [
  "view",
  "lng",
  "lat",
  "zoom",
  "bearing",
  "pitch",
  "co2Min",
  "co2Max",
  "since",
  "until",
  "metric",
  "placeType",
];

// Only an explicit, versioned view link opts out of automatic geolocation.
// Unknown query parameters are never copied into the generated public link.
export function parseMapView(query: URLSearchParams): ParsedView {
  if (!query.has("view")) return { invalid: false };
  const invalid = { invalid: true };
  if (
    query.get("view") !== "1" ||
    fields.some((key) => query.getAll(key).length > 1)
  )
    return invalid;
  function number(key: string, min: number, max: number, fallback = NaN) {
    const raw = query.get(key);
    if (raw === null) return fallback;
    if (!/^-?\d+(\.\d+)?$/.test(raw)) return NaN;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? value : NaN;
  }
  const camera: MapCamera = {
    longitude: number("lng", -180, 180),
    latitude: number("lat", -85.051129, 85.051129),
    zoom: number("zoom", 0, 22),
    bearing: number("bearing", -180, 180, 0),
    pitch: number("pitch", 0, 85, 0),
  };
  if (!Object.values(camera).every(Number.isFinite)) return invalid;
  const filters: MapFilters = {};
  const metric = query.get("metric");
  if (metric !== null) {
    if (
      metric !== "co2" &&
      metric !== "temperature" &&
      metric !== "humidity" &&
      metric !== "pm25"
    )
      return invalid;
    filters.metric = metric;
  }
  const placeType = query.get("placeType");
  if (placeType !== null) {
    if (!isPlaceType(placeType)) return invalid;
    filters.placeType = placeType;
  }
  for (const key of ["co2Min", "co2Max"] as const) {
    if (!query.has(key)) continue;
    filters[key] = number(key, 0, 100000);
    if (!Number.isFinite(filters[key])) return invalid;
  }
  if ((filters.co2Min ?? 0) > (filters.co2Max ?? 100000)) return invalid;
  for (const key of ["since", "until"] as const) {
    const value = query.get(key);
    if (value === null) continue;
    // The filter UI uses whole UTC days, with an exclusive upper boundary.
    if (!/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(value)) return invalid;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== value)
      return invalid;
    filters[key] = value;
  }
  if (filters.since && filters.until && filters.since >= filters.until)
    return invalid;
  return { view: { camera, filters }, invalid: false };
}

export function mapViewPath(camera: MapCamera, filters: MapFilters) {
  const query = new URLSearchParams(filterQuery(filters));
  query.set("view", "1");
  query.set(
    "lng",
    String(Number(normalLongitude(camera.longitude).toFixed(5))),
  );
  query.set(
    "lat",
    String(
      Number(
        Math.max(-85.05112, Math.min(85.05112, camera.latitude)).toFixed(5),
      ),
    ),
  );
  query.set("zoom", String(Number(camera.zoom.toFixed(2))));
  query.set(
    "bearing",
    String(Number(normalLongitude(camera.bearing).toFixed(2))),
  );
  query.set("pitch", String(Number(camera.pitch.toFixed(2))));
  return `/?${query}`;
}
