import { cookies } from "next/headers";
import { authRequest, saveSession } from "@/lib/services/session";
import { validNonce } from "@/lib/services/oauth";
export async function GET(request: Request) {
  const origin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
  const jar = await cookies();
  const verifier = jar.get("icaan_oauth_verifier")?.value;
  const nonce = jar.get("icaan_oauth_nonce")?.value;
  const query = new URL(request.url).searchParams;
  const code = query.get("code");
  let destination = "/account?error=google";
  if (
    process.env.ICAAN_FIXTURE_GOOGLE === "true" &&
    verifier &&
    /^[A-Za-z0-9_-]{43}$/.test(verifier) &&
    code &&
    code.length < 256 &&
    validNonce(nonce, query.get("nonce"))
  ) {
    const forOrganization = jar.get("icaan_oauth_org")?.value === nonce;
    // An unbound URL must not consume a legitimate pending sign-in.
    for (const name of [
      "icaan_oauth_verifier",
      "icaan_oauth_nonce",
      "icaan_oauth_org",
    ])
      jar.set(name, "", {
        path: "/api/account/google",
        maxAge: 0,
        httpOnly: true,
        sameSite: "lax",
        secure: origin.startsWith("https:"),
      });
    try {
      await saveSession(
        await authRequest("token?grant_type=pkce", {
          auth_code: code,
          code_verifier: verifier,
        }),
        "oauth-return",
      );
      destination = forOrganization ? "/organizations" : "/account?done=1";
    } catch {}
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL(destination, origin).toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
