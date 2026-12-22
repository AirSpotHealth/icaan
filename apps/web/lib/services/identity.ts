export function authConfigured() {
  // The old password fixture is confined to the isolated loopback test server.
  return (
    (process.env.NODE_ENV === "test" ||
      (process.env.WEB_ORIGIN === "http://127.0.0.1:3300" &&
        process.env.ICAAN_FIXTURE_URL === "https://127.0.0.1:3302")) &&
    !!(process.env.ICAAN_FIXTURE_URL && process.env.ICAAN_FIXTURE_KEY) &&
    !process.env.ICAAN_COGNITO_CLIENT
  );
}
export class IdentityError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super("Identity request failed");
  }
}

export async function resendConfirmation(email: string) {
  try {
    await authRequest("resend", { type: "signup", email });
  } catch (error) {
    // Match the same response for unknown/already-confirmed accounts. Keep
    // rate limits and provider outages visible without exposing account state.
    if (error instanceof IdentityError && [400, 422].includes(error.status))
      return;
    throw error;
  }
}
export async function authRequest(
  path: string,
  body: unknown,
  accessToken?: string,
  method: "POST" | "PUT" = "POST",
) {
  if (!authConfigured())
    throw Error("Account access is not connected in this preview yet.");
  const base = new URL(process.env.ICAAN_FIXTURE_URL!);
  if (
    base.protocol !== "https:" &&
    !(process.env.NODE_ENV !== "production" && base.hostname === "localhost")
  )
    throw Error("Account configuration is invalid.");
  const response = await fetch(new URL(`/auth/v1/${path}`, base), {
    method,
    headers: {
      apikey: process.env.ICAAN_FIXTURE_KEY!,
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new IdentityError(
      response.status,
      typeof detail?.error_code === "string" ? detail.error_code : "unknown",
    );
  }
  return response.status === 204 ? {} : response.json();
}
