import { cookies } from "next/headers";
import { authConfigured, authRequest, IdentityError } from "./identity";
import { createPKCE, validNonce } from "./oauth";
import {
  cookieOptions,
  parseSession,
  sessionCookie,
  refreshCookie,
} from "./session-tokens";

export const recoveryCookie = "icaan_recovery";
const verifierCookie = "icaan_recovery_verifier";
const nonceCookie = "icaan_recovery_nonce";
const genericMessage =
  "If an account uses this email, you’ll receive a password reset link.";
export class RecoveryError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}
function origin() {
  return process.env.WEB_ORIGIN ?? "http://localhost:3000";
}
function flowOptions(maxAge: number) {
  return {
    ...cookieOptions(maxAge),
    sameSite: "lax" as const,
    path: "/api/account/recovery",
  };
}
function recoveryOptions(maxAge: number) {
  // Email starts on another site. Lax permits the top-level callback redirect;
  // password writes still require an exact Origin match and provider validation.
  return { ...cookieOptions(maxAge), sameSite: "lax" as const };
}
function validToken(value: string | undefined): value is string {
  return !!value && value.length <= 3800 && /^[A-Za-z0-9._~-]+$/.test(value);
}
export function recoveryConfigured() {
  return authConfigured() && process.env.PASSWORD_RECOVERY_ENABLED === "true";
}
export async function requestRecovery(email: unknown) {
  if (!recoveryConfigured())
    throw new RecoveryError(
      "Password recovery is temporarily unavailable.",
      503,
    );
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  )
    throw new RecoveryError("Enter a valid email address.");
  const flow = createPKCE();
  const callback = new URL("/api/account/recovery/callback", origin());
  callback.searchParams.set("nonce", flow.nonce);
  try {
    await authRequest(
      `recover?${new URLSearchParams({ redirect_to: callback.toString() })}`,
      {
        email,
        code_challenge: flow.challenge,
        code_challenge_method: "s256",
      },
    );
  } catch (error) {
    if (!(error instanceof IdentityError && error.code === "user_not_found")) {
      if (error instanceof IdentityError && error.status === 429)
        throw new RecoveryError(
          "Please wait a minute before requesting another link.",
          429,
        );
      throw new RecoveryError(
        "We couldn’t request a reset link. Please try again shortly.",
        503,
      );
    }
  }
  const jar = await cookies();
  jar.set(verifierCookie, flow.verifier, flowOptions(3600));
  jar.set(nonceCookie, flow.nonce, flowOptions(3600));
  jar.set(recoveryCookie, "", recoveryOptions(0));
  return { message: genericMessage };
}
export async function exchangeRecovery(query: URLSearchParams) {
  const jar = await cookies();
  const verifier = jar.get(verifierCookie)?.value;
  const nonce = jar.get(nonceCookie)?.value;
  const code = query.get("code");
  if (
    !verifier ||
    !/^[A-Za-z0-9_-]{43}$/.test(verifier) ||
    !code ||
    code.length >= 256 ||
    !validNonce(nonce, query.get("nonce"))
  )
    return false;
  // One attempt per browser-bound email link, after validating its binding.
  jar.set(verifierCookie, "", flowOptions(0));
  jar.set(nonceCookie, "", flowOptions(0));
  jar.set(recoveryCookie, "", recoveryOptions(0));
  try {
    const session = parseSession(
      await authRequest("token?grant_type=pkce", {
        auth_code: code,
        code_verifier: verifier,
      }),
    );
    // Never turn recovery into a general application sign-in automatically.
    jar.set(
      recoveryCookie,
      session.accessToken,
      recoveryOptions(Math.min(600, session.expiresIn)),
    );
    return true;
  } catch {
    return false;
  }
}
export async function hasRecovery() {
  return validToken((await cookies()).get(recoveryCookie)?.value);
}
export async function updateRecoveryPassword(password: unknown) {
  const jar = await cookies();
  const token = jar.get(recoveryCookie)?.value;
  if (!validToken(token))
    throw new RecoveryError(
      "This reset link has expired. Request a new one.",
      401,
    );
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  )
    throw new RecoveryError("Use a password of 8–128 characters.");
  try {
    await authRequest("user", { password }, token, "PUT");
  } catch (error) {
    if (error instanceof IdentityError) {
      if (error.status === 401 || error.status === 403) {
        jar.set(recoveryCookie, "", recoveryOptions(0));
        throw new RecoveryError(
          "This reset link has expired. Request a new one.",
          401,
        );
      }
      if (error.code === "weak_password")
        throw new RecoveryError("Choose a stronger password and try again.");
      if (error.code === "same_password")
        throw new RecoveryError(
          "Use a different password, or sign in if you already updated it.",
        );
      if (error.status === 429)
        throw new RecoveryError(
          "Please wait a minute before trying again.",
          429,
        );
    }
    throw new RecoveryError(
      "We couldn’t confirm the password update. Try signing in, or retry shortly.",
      503,
    );
  }
  // Password success is independent of a subsequent revocation outage.
  // Existing access tokens can remain valid until provider expiry; do not claim otherwise.
  try {
    await authRequest("logout?scope=global", {}, token);
  } catch {}
  for (const name of [recoveryCookie, sessionCookie, refreshCookie])
    jar.set(name, "", cookieOptions(0));
  return { ok: true };
}
