import { sameOrigin, reply } from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; deviceId: string }> },
) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const { id, deviceId } = await context.params;
    const { response, data } = await forwardAuthenticatedJSON(
      `/api/v1/organizations/${encodeURIComponent(id)}/devices/${encodeURIComponent(deviceId)}/revoke`,
      "POST",
      {},
    );
    if (!response.ok) {
      const msg =
        (data as { error?: { message?: string } } | null)?.error?.message ??
        "Could not revoke device key.";
      return reply({ error: msg }, response.status);
    }
    return reply(data, response.status);
  } catch {
    return reply({ error: "Could not revoke device key." }, 503);
  }
}
