import { accountAPI } from "@/lib/services/session";
import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import type { components } from "@/lib/api.generated";
export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const limit = query.has("limit") ? Number(query.get("limit")) : 100;
    const cursor = query.get("cursor") ?? undefined;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (cursor?.length ?? 0) > 192
    )
      return reply(
        {
          error: "This review page is invalid. Return to the oldest readings.",
        },
        400,
      );
    const { data, error, response } = await (
      await accountAPI()
    ).GET("/api/v1/review", {
      params: { query: { limit, cursor } },
      signal: AbortSignal.timeout(10000),
    });
    const message =
      response.status === 401
        ? "Your session has expired. Sign in again to review readings."
        : response.status === 403
          ? "This account does not have reviewer access."
          : (error?.error.message ??
            "The review queue could not load. Please retry.");
    const result = reply(data ?? { error: message }, response.status);
    const next = response.headers.get("X-Next-Cursor");
    if (response.ok && next) result.headers.set("X-Next-Cursor", next);
    return result;
  } catch {
    return reply(
      { error: "The review queue could not load. Please retry." },
      503,
    );
  }
}
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    const { data, error, response } = await (
      await accountAPI()
    ).POST("/api/v1/review", {
      body: body as components["schemas"]["ReviewDecision"],
    });
    return reply(
      data ?? { error: error?.error.message ?? "Review could not be saved." },
      response.status,
    );
  } catch {
    return reply({ error: "Review could not be saved. Please retry." }, 503);
  }
}
