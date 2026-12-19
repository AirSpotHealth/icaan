import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";

export async function GET() {
  try {
    const { response, data } = await forwardAuthenticatedJSON("/api/v1/profile", "GET");
    if (!response.ok) {
      return reply(
        { error: (data as { error?: { message?: string } } | null)?.error?.message ?? "Profile unavailable." },
        response.status,
      );
    }
    return reply(data ?? { profile: null }, 200);
  } catch {
    return reply({ error: "Profile unavailable." }, 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const { response, data } = await forwardAuthenticatedJSON("/api/v1/profile", "POST", body);
    if (!response.ok) {
      return reply(
        { error: (data as { error?: { message?: string } } | null)?.error?.message ?? "Could not save profile." },
        response.status,
      );
    }
    return reply(data, 200);
  } catch {
    return reply({ error: "Could not save profile." }, 503);
  }
}
