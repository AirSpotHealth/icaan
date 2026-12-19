import {
  sameOrigin,
  smallJSON,
  reply,
  clientHeaders,
  upstreamReply,
} from "@/lib/services/request";
import { internalAPIOrigin } from "@/lib/services/org-api";

export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    Object.assign(headers, clientHeaders(request));
    const key = request.headers.get("X-Photo-Key");
    if (key) headers["X-Photo-Key"] = key;
    const response = await fetch(
      `${internalAPIOrigin()}/api/v1/submissions/guest`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const msg =
        (data as { error?: { message?: string } } | null)?.error?.message ??
        "Could not save your guest reading.";
      return upstreamReply({ error: msg }, response);
    }
    return reply(data, 200);
  } catch {
    return reply(
      { error: "Could not save your guest reading. Please try again." },
      503,
    );
  }
}
