import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
export function createPKCE() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    nonce: randomBytes(24).toString("hex"),
  };
}
export function validNonce(saved: string | undefined, received: string | null) {
  if (
    !saved ||
    !received ||
    !/^[a-f0-9]{48}$/.test(saved) ||
    !/^[a-f0-9]{48}$/.test(received)
  )
    return false;
  return timingSafeEqual(Buffer.from(saved), Buffer.from(received));
}
export function googleAuthorizeURL(
  base: string,
  origin: string,
  challenge: string,
  nonce: string,
) {
  const provider = new URL("/auth/v1/authorize", base);
  if (provider.protocol !== "https:")
    throw Error("HTTPS identity provider required");
  const callback = new URL("/api/account/google/callback", origin);
  callback.searchParams.set("nonce", nonce);
  provider.search = new URLSearchParams({
    provider: "google",
    redirect_to: callback.toString(),
    code_challenge: challenge,
    code_challenge_method: "s256",
    scopes: "email profile",
  }).toString();
  return provider;
}
