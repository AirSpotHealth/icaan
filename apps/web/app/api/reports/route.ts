import {
  sameOrigin,
  smallJSON,
  reply,
  upstreamReply,
  clientHeaders,
} from "@/lib/services/request";
import { accountAPI } from "@/lib/services/session";
import type { components } from "@/lib/api.generated";
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  const body = await smallJSON(request).catch(() => null);
  if (!body) return reply({ error: "Invalid report." }, 400);
  try {
    const { data, response } = await (
      await accountAPI()
    ).POST("/api/v1/reports", {
      body: body as components["schemas"]["ReportInput"],
      headers: clientHeaders(request),
      signal: AbortSignal.timeout(8000),
    });
    return upstreamReply(
      data ?? { error: "Could not submit report." },
      response,
    );
  } catch {
    return reply({ error: "Reports unavailable." }, 503);
  }
}
