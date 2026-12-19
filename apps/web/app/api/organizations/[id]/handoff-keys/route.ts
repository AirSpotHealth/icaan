import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const { id } = await context.params;
    const body = await smallJSON(request);
    const { response, data } = await forwardAuthenticatedJSON(
      `/api/v1/organizations/${encodeURIComponent(id)}/handoff-keys`,
      "POST",
      body,
    );
    if (!response.ok) {
      const msg =
        (data as { error?: { message?: string } } | null)?.error?.message ??
        "Could not create handoff key.";
      return reply({ error: msg }, response.status);
    }
    return reply(data, response.status);
  } catch {
    return reply({ error: "Could not create handoff key." }, 503);
  }
}
