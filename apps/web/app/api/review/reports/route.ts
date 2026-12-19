import {
  sameOrigin,
  smallJSON,
  reply,
  upstreamReply,
} from "@/lib/services/request";
import { accountAPI } from "@/lib/services/session";
import type { components } from "@/lib/api.generated";
export async function GET() {
  try {
    const { data, response } = await (
      await accountAPI()
    ).GET("/api/v1/review/reports", { signal: AbortSignal.timeout(8000) });
    return upstreamReply(data ?? { error: "Reports unavailable." }, response);
  } catch {
    return reply({ error: "Reports unavailable." }, 503);
  }
}
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  const body = await smallJSON(request).catch(() => null);
  if (!body) return reply({ error: "Invalid report." }, 400);
  try {
    const { data, response } = await (
      await accountAPI()
    ).POST("/api/v1/review/reports", {
      body: body as components["schemas"]["CheckReport"],
      signal: AbortSignal.timeout(8000),
    });
    return upstreamReply(
      data ?? { error: "Could not update report." },
      response,
    );
  } catch {
    return reply({ error: "Reports unavailable." }, 503);
  }
}
