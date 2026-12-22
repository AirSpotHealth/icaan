import { isCognitoRefresh, revokeCognito } from "./cognito";
import { cookies } from "next/headers";
import createClient from "openapi-fetch";
import type { paths } from "@/lib/api.generated";
import {
  cookieOptions,
  parseSession,
  refreshCookie,
  refreshLifetime,
  sessionCookie,
  needsRefresh,
} from "./session-tokens";
import { authConfigured, authRequest } from "./identity";
export { authConfigured, authRequest } from "./identity";
export { sessionCookie, refreshCookie } from "./session-tokens";
export async function accountAPI() {
  const token = (await cookies()).get(sessionCookie)?.value;
  return createClient<paths>({
    baseUrl: process.env.API_INTERNAL_URL ?? "http://localhost:8080",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store",
  });
}
export async function accountStatus() {
  if (!(await cookies()).get(sessionCookie)?.value) return null;
  const api = await accountAPI();
  const result = await api.GET("/api/v1/account", {
    signal: AbortSignal.timeout(8000),
  });
  if ([401, 403].includes(result.response.status)) return null;
  if (!result.data || !result.response.ok) throw Error("Account unavailable");
  return result.data;
}
export async function saveSession(
  data: unknown,
  context: "same-site" | "oauth-return" = "same-site",
) {
  const session = parseSession(data);
  const jar = await cookies();
  // OAuth arrives through a cross-site navigation chain. Lax permits the first
  // account-page GET; state-changing routes still require an exact Origin match.
  const options = (maxAge: number) => ({
    ...cookieOptions(maxAge),
    sameSite:
      context === "oauth-return" ? ("lax" as const) : ("strict" as const),
  });
  jar.set(sessionCookie, session.accessToken, options(session.expiresIn));
  jar.set(refreshCookie, session.refreshToken, options(refreshLifetime));
}

export async function signOutSession() {
  const jar = await cookies();
  let access = jar.get(sessionCookie)?.value;
  const refresh = jar.get(refreshCookie)?.value;
  try {
    if (refresh && isCognitoRefresh(refresh)) {
      await revokeCognito(refresh);
      return;
    }
    if (authConfigured()) {
      if (
        refresh &&
        refresh.length <= 3800 &&
        /^[A-Za-z0-9._~-]+$/.test(refresh) &&
        needsRefresh(access)
      ) {
        access = parseSession(
          await authRequest("token?grant_type=refresh_token", {
            refresh_token: refresh,
          }),
        ).accessToken;
      }
      if (access && access.length <= 3800 && /^[A-Za-z0-9._~-]+$/.test(access))
        await authRequest("logout?scope=local", {}, access);
    }
  } catch {
    // Local logout must still work during an identity outage. Remote revocation
    // cannot be guaranteed then; no credentials or provider errors are logged.
  } finally {
    jar.set(sessionCookie, "", cookieOptions(0));
    jar.set(refreshCookie, "", cookieOptions(0));
  }
}
