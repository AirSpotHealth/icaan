export const sessionCookie = "icaan_session";
export const refreshCookie = "icaan_refresh";
export const refreshLifetime = 30 * 24 * 60 * 60;

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: (process.env.WEB_ORIGIN ?? "").startsWith("https:"),
    sameSite: "strict" as const,
    path: "/",
    maxAge,
  };
}

export function parseSession(value: unknown) {
  if (!value || typeof value !== "object")
    throw Error("Invalid identity response");
  const data = value as Record<string, unknown>;
  // Keep each cookie below browser limits, including its name/attributes.
  const token = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 3800 &&
    /^[A-Za-z0-9._~-]+$/.test(value);
  if (
    !token(data.access_token) ||
    !token(data.refresh_token) ||
    typeof data.expires_in !== "number" ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in < 1
  )
    throw Error("Invalid identity response");
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: Math.min(Math.floor(data.expires_in), 3600),
  };
}

// Only a renewal hint. Authorization always verifies the token in the Go API.
export function needsRefresh(token: string | undefined, now = Date.now()) {
  if (!token || token.length > 3800) return true;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return true;
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    return (
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      payload.exp * 1000 <= now + 60000
    );
  } catch {
    return true;
  }
}
