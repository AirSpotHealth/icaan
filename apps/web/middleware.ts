// Retain Edge middleware for the pinned Cloudflare adapter; proxy.ts forces Node.
import {
  cognitoSettings,
  isCognitoRefresh,
  refreshCognito,
  CognitoExpired,
} from "./lib/services/cognito";
import { NextRequest, NextResponse } from "next/server";
import {
  authConfigured,
  authRequest,
  IdentityError,
} from "./lib/services/identity";
import {
  cookieOptions,
  needsRefresh,
  parseSession,
  refreshCookie,
  refreshLifetime,
  sessionCookie,
} from "./lib/services/session-tokens";

export async function middleware(request: NextRequest) {
  // Sign-in, sign-out and OAuth handlers own their cookie changes.
  if (request.nextUrl.pathname === "/api/account" && request.method !== "GET")
    return NextResponse.next();
  const refresh = request.cookies.get(refreshCookie)?.value;
  if (cognitoSettings() && refresh && !isCognitoRefresh(refresh)) {
    // A retired provider cookie must never be exchanged or block a fresh login.
    request.cookies.delete(sessionCookie);
    request.cookies.delete(refreshCookie);
    const response = NextResponse.next({
      request: { headers: request.headers },
    });
    response.cookies.set(sessionCookie, "", cookieOptions(0));
    response.cookies.set(refreshCookie, "", cookieOptions(0));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  if (
    (!cognitoSettings() && !authConfigured()) ||
    !refresh ||
    !needsRefresh(request.cookies.get(sessionCookie)?.value)
  )
    return NextResponse.next();
  if (
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.headers.get("origin") !==
      (process.env.WEB_ORIGIN ?? "http://localhost:3000")
  )
    return NextResponse.json(
      { error: "Request origin not allowed." },
      { status: 403 },
    );
  try {
    if (refresh.length > 3800 || !/^[A-Za-z0-9._~-]+$/.test(refresh))
      throw new IdentityError(400, "refresh_token_not_found");
    const session = parseSession(
      isCognitoRefresh(refresh)
        ? await refreshCognito(refresh)
        : await authRequest("token?grant_type=refresh_token", {
            refresh_token: refresh,
          }),
    );
    // Forward renewed credentials to this request's server components/handlers.
    request.cookies.set(sessionCookie, session.accessToken);
    request.cookies.set(refreshCookie, session.refreshToken);
    const response = NextResponse.next({
      request: { headers: request.headers },
    });
    response.cookies.set(
      sessionCookie,
      session.accessToken,
      cookieOptions(session.expiresIn),
    );
    response.cookies.set(
      refreshCookie,
      session.refreshToken,
      cookieOptions(refreshLifetime),
    );
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    const revoked =
      error instanceof CognitoExpired ||
      (error instanceof IdentityError &&
        [
          "refresh_token_not_found",
          "refresh_token_already_used",
          "session_not_found",
          "session_expired",
          "user_banned",
          "user_not_found",
        ].includes(error.code));
    if (!revoked) {
      // Outages and rate limits must not erase a recoverable session or forward a write.
      if (!request.nextUrl.pathname.startsWith("/api/")) {
        const target = new URL("/session-unavailable", request.url);
        target.searchParams.set("returnTo", request.nextUrl.pathname);
        const response = NextResponse.redirect(target, 303);
        response.headers.set("Cache-Control", "private, no-store");
        response.headers.set("Retry-After", "5");
        return response;
      }
      return NextResponse.json(
        { error: "Sign-in is temporarily unavailable. Please try again." },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store", "Retry-After": "5" },
        },
      );
    }
    request.cookies.delete(sessionCookie);
    request.cookies.delete(refreshCookie);
    const response = NextResponse.next({
      request: { headers: request.headers },
    });
    response.cookies.set(sessionCookie, "", cookieOptions(0));
    response.cookies.set(refreshCookie, "", cookieOptions(0));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
}

// Public maps, tiles, search, assets and venue pages never renew sessions.
export const config = {
  matcher: [
    "/dashboard",
    "/account",
    "/organizations",
    "/api/organizations/:path*",
    "/api/measurements/:id/approval",
    "/api/review/organizations",
    "/my-readings",
    "/review",
    "/api/account",
    "/api/profile",
    "/api/account/settings",
    "/api/submissions",
    "/api/review",
  ],
};
