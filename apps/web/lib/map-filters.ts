import type { paths } from "./api.generated";
type Query = NonNullable<
  paths["/api/v1/map/snapshot"]["get"]["parameters"]["query"]
>;
export type MapFilters = Pick<
  Query,
  "co2Min" | "co2Max" | "since" | "until" | "metric" | "placeType"
>;
export function filterQuery(filters: MapFilters) {
  return new URLSearchParams(
    Object.entries(filters)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  ).toString();
}
