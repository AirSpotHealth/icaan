import createClient from "openapi-fetch";
import type { paths, components } from "./api.generated";
export const apiURL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
export const api = createClient<paths>({ baseUrl: apiURL });
export type Point = components["schemas"]["Point"];
export type VenueDetail = components["schemas"]["VenueDetail"];
export type Bounds = {
  west: number;
  south: number;
  east: number;
  north: number;
};
export type LiveMessage = components["schemas"]["LiveMessage"];
export function validLive(value: unknown): value is LiveMessage {
  if (!value || typeof value !== "object") return false;
  const v = value as LiveMessage;
  return (
    ["snapshot", "delta"].includes(v.type) &&
    Number.isSafeInteger(v.revision) &&
    v.revision >= 0 &&
    typeof v.resync === "boolean" &&
    (v.count === undefined ||
      (Number.isSafeInteger(v.count) && v.count >= 0 && v.count <= 2000)) &&
    Array.isArray(v.points) &&
    v.points.length <= 2000 &&
    v.points.every(
      (p) =>
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        Number.isFinite(p.longitude) &&
        Math.abs(p.longitude) <= 180 &&
        Number.isFinite(p.latitude) &&
        Math.abs(p.latitude) <= 90 &&
        (Number.isFinite(p.co2) ||
          (p.co2 === undefined &&
            (Number.isFinite(p.value) ||
              (p.revision === 0 &&
                p.observedAt === undefined &&
                p.value === undefined)))) &&
        (p.value === undefined || Number.isFinite(p.value)) &&
        Number.isSafeInteger(p.revision),
    )
  );
}
export function queryBounds(bounds: Bounds) {
  return new URLSearchParams(
    Object.entries(bounds).map(([k, v]) => [k, String(v)]),
  ).toString();
}
export function normalLongitude(n: number) {
  return ((((n + 180) % 360) + 360) % 360) - 180;
}
