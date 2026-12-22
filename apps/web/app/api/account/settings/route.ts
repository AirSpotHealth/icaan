import {
  sameOrigin,
  smallJSON,
  reply,
  upstreamReply,
} from "@/lib/services/request";
import { forwardAuthenticatedJSON } from "@/lib/services/org-api";
import { signOutSession } from "@/lib/services/session";
import { accountLimit, limitedResponse } from "@/lib/services/account-limits";

export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  let body;
  try {
    body = await smallJSON(request);
  } catch {
    return reply({ error: "Invalid request." }, 400);
  }
  if (body.action === "confirm" || body.action === "reset") {
    const delay = accountLimit(
      request,
      body.action === "confirm" ? "password" : "recovery",
    );
    if (delay) return limitedResponse(delay);
  }
  try {
    const { response, data } = await forwardAuthenticatedJSON(
      "/api/v1/account/settings",
      "POST",
      body,
    );
    const result = data as {
      signedOut?: boolean;
      error?: { message?: string; code?: string };
    } | null;
    if (!response.ok)
      return upstreamReply(
        {
          error: result?.error?.message ?? "Account settings unavailable.",
          code: result?.error?.code,
        },
        response,
      );
    if (result?.signedOut) await signOutSession();
    return reply(data, response.status);
  } catch {
    return reply(
      {
        error:
          "Couldn’t confirm the change. Check your account before retrying.",
      },
      503,
    );
  }
}
