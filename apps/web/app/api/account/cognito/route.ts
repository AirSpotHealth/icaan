import { cookies } from "next/headers";
import { authorizationUrl, cognitoSettings } from "@/lib/services/cognito";
import { createPKCE } from "@/lib/services/oauth";
import { sameOrigin, reply } from "@/lib/services/request";
import { accountLimit, limitedResponse } from "@/lib/services/account-limits";
export async function POST(request: Request) {
  if (!sameOrigin(request) || !cognitoSettings())
    return reply({ error: "Sign-in unavailable." }, 403);
  const delay = accountLimit(request, "google");
  if (delay) return limitedResponse(delay);
  const { nonce, verifier, challenge } = createPKCE();
  const jar = await cookies();
  const options = {
    path: "/api/account/cognito",
    secure: true,
    httpOnly: true,
    sameSite: "lax" as const,
    maxAge: 600,
  };
  jar.set("icaan_cg_state", nonce, options);
  jar.set("icaan_cg_verifier", verifier, options);
  jar.set(
    "icaan_cg_org",
    new URL(request.url).searchParams.get("org") === "1" ? nonce : "",
    options,
  );
  return new Response(null, {
    status: 303,
    headers: {
      Location: authorizationUrl(
        challenge,
        nonce,
        new URL(request.url).searchParams.get("provider") === "google",
      ).toString(),
      "Cache-Control": "no-store",
    },
  });
}
