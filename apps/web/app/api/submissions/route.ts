import { accountAPI } from "@/lib/services/session";
import {
  sameOrigin,
  smallJSON,
  reply,
  clientHeaders,
  upstreamReply,
} from "@/lib/services/request";
import type { components } from "@/lib/api.generated";
export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const limit = query.has("limit") ? Number(query.get("limit")) : 100;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (query.get("cursor")?.length ?? 0) > 128
    )
      return reply(
        {
          error:
            "This reading page is invalid. Return to your latest readings.",
        },
        400,
      );
    const { data, error, response } = await (
      await accountAPI()
    ).GET("/api/v1/submissions", {
      params: { query: { limit, cursor: query.get("cursor") ?? undefined } },
      signal: AbortSignal.timeout(10000),
    });
    const result = reply(
      data ?? {
        error:
          response.status === 401
            ? "Your session has expired. Sign in again to see your readings."
            : (error?.error.message ?? "Readings are unavailable."),
      },
      response.status,
    );
    const next = response.headers.get("X-Next-Cursor");
    if (response.ok && next) result.headers.set("X-Next-Cursor", next);
    return result;
  } catch {
    return reply({ error: "Readings are unavailable. Please try again." }, 503);
  }
}
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const { data, error, response } = await (
      await accountAPI()
    ).POST("/api/v1/submissions", {
      headers: clientHeaders(request),
      body: body as components["schemas"]["SubmissionInput"],
    });
    return upstreamReply(
      data ?? { error: error?.error.message ?? "Could not save your reading." },
      response,
    );
  } catch {
    return reply(
      {
        error:
          "Could not save your reading. Your form is still here; please try again.",
      },
      503,
    );
  }
}
