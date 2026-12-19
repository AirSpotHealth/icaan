import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";

export async function GET() {
  try {
    const { response, data } = await forwardAuthenticatedJSON(
      "/api/v1/organizations",
      "GET",
    );
    if (!response.ok) {
      const msg =
        response.status === 401
          ? "Sign in to manage organizations."
          : ((data as { error?: { message?: string } } | null)?.error?.message ??
            "Organizations are unavailable.");
      return reply({ error: msg }, response.status);
    }
    return reply(data ?? [], 200);
  } catch {
    return reply({ error: "Organizations are unavailable." }, 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const { response, data } = await forwardAuthenticatedJSON(
      "/api/v1/organizations",
      "POST",
      body,
    );
    if (!response.ok) {
      const msg =
        (data as { error?: { message?: string } } | null)?.error?.message ??
        "Could not create organization.";
      return reply({ error: msg }, response.status);
    }
    return reply(data, response.status);
  } catch {
    return reply({ error: "Could not create organization." }, 503);
  }
}
