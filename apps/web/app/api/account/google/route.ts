import { accountLimit, limitedResponse } from "@/lib/services/account-limits";
import { cookies } from "next/headers";
import { authConfigured } from "@/lib/services/session";
import { sameOrigin, reply } from "@/lib/services/request";
import { createPKCE, googleAuthorizeURL } from "@/lib/services/oauth";
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  if (!authConfigured() || process.env.ICAAN_FIXTURE_GOOGLE !== "true")
    return reply(
      { error: "Google sign-in is not connected in this preview yet." },
      503,
    );
  const delay = accountLimit(request, "google");
  if (delay) return limitedResponse(delay);
  try {
    const origin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    const flow = createPKCE();
    const url = googleAuthorizeURL(
      process.env.ICAAN_FIXTURE_URL!,
      origin,
      flow.challenge,
      flow.nonce,
    );
    const jar = await cookies();
    const options = {
      httpOnly: true,
      secure: origin.startsWith("https:"),
      sameSite: "lax" as const,
      path: "/api/account/google",
      maxAge: 600,
    };
    jar.set("icaan_oauth_verifier", flow.verifier, options);
    jar.set("icaan_oauth_nonce", flow.nonce, options);
    if (new URL(request.url).searchParams.get("org") === "1")
      jar.set("icaan_oauth_org", flow.nonce, options);
    else jar.set("icaan_oauth_org", "", { ...options, maxAge: 0 });
    return new Response(null, {
      status: 303,
      headers: { Location: url.toString(), "Cache-Control": "no-store" },
    });
  } catch {
    return reply(
      { error: "Google sign-in is unavailable. Please try again later." },
      503,
    );
  }
}
