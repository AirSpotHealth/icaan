import {
  sameOrigin,
  reply,
  clientHeaders,
  upstreamReply,
} from "@/lib/services/request";
import { internalAPIOrigin } from "@/lib/services/org-api";

export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ ok: false, error: "Request origin not allowed." }, 403);
  try {
    const raw = await request.text();
    if (raw.length > 192 * 1024) {
      return reply({ ok: false, error: "Handoff payload too large." }, 413);
    }
    const response = await fetch(
      `${internalAPIOrigin()}/api/v1/handoff/decrypt`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...clientHeaders(request),
        },
        body: raw,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) {
      const msg =
        (payload as { error?: { message?: string } } | null)?.error?.message ??
        "Device handoff verification failed.";
      return upstreamReply({ ok: false, error: msg }, response);
    }
    return reply(payload, 200);
  } catch {
    return reply({ ok: false, error: "Handoff service unavailable." }, 503);
  }
}
