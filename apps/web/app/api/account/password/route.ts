import { accountLimit, limitedResponse } from "@/lib/services/account-limits";
import { updateRecoveryPassword, RecoveryError } from "@/lib/services/recovery";
import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  const delay = accountLimit(request, "password");
  if (delay) return limitedResponse(delay);
  try {
    const body = await smallJSON(request);
    return reply(await updateRecoveryPassword(body.password));
  } catch (error) {
    const response = reply(
      {
        error:
          error instanceof RecoveryError
            ? error.message
            : "Unable to update your password. Please try again.",
      },
      error instanceof RecoveryError ? error.status : 400,
    );
    if (response.status === 429) response.headers.set("Retry-After", "60");
    return response;
  }
}
