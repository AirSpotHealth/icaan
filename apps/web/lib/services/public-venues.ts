import "server-only";
import { cache } from "react";
import createClient from "openapi-fetch";
import type { paths } from "../api.generated";

// Public projection only. Request-local memoization shares the metadata/page
// lookup; no persistent cache can keep a withdrawn venue publicly accessible.
export const getPublicVenue = cache(async (id: string) => {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return null;
  const client = createClient<paths>({
    baseUrl:
      process.env.API_INTERNAL_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://localhost:8080",
  });
  const { data, response } = await client.GET("/api/v1/venues/{id}", {
    params: { path: { id } },
    cache: "no-store",
    signal: AbortSignal.timeout(4000),
  });
  if (response.status === 404) return null;
  if (!data) throw Error("Venue service unavailable");
  return data;
});
