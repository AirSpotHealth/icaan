import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";

export async function GET() {
  try {
    const { response, data } = await forwardAuthenticatedJSON(
      "/api/v1/review/organizations",
      "GET",
    );
    if (!response.ok) {
      return reply(
        { error: (data as { error?: { message?: string } } | null)?.error?.message ?? "Pending organizations unavailable." },
        response.status,
      );
    }
    return reply(data ?? [], 200);
  } catch {
    return reply({ error: "Pending organizations unavailable." }, 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const { response, data } = await forwardAuthenticatedJSON(
      "/api/v1/review/organizations",
      "POST",
      body,
    );
    if (!response.ok) {
      return reply(
        { error: (data as { error?: { message?: string } } | null)?.error?.message ?? "Could not record organization decision." },
        response.status,
      );
    }
    return reply(data, 200);
  } catch {
    return reply({ error: "Could not record organization decision." }, 503);
  }
}
