import { accountLimit, limitedResponse } from "@/lib/services/account-limits";
import { requestRecovery, RecoveryError } from "@/lib/services/recovery";
import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  const delay = accountLimit(request, "recovery");
  if (delay) return limitedResponse(delay);
  try {
    const body = await smallJSON(request);
    return reply(await requestRecovery(body.email));
  } catch (error) {
    const response = reply(
      {
        error:
          error instanceof RecoveryError
            ? error.message
            : "Unable to request a reset link. Please try again.",
      },
      error instanceof RecoveryError ? error.status : 400,
    );
    if (response.status === 429) response.headers.set("Retry-After", "60");
    return response;
  }
}
