import { cookies } from "next/headers";
import { validNonce } from "@/lib/services/oauth";
import { cognitoSettings, exchange } from "@/lib/services/cognito";
import { parseSession } from "@/lib/services/session-tokens";
import { saveSession } from "@/lib/services/session";
export async function GET(request: Request) {
  const cfg = cognitoSettings();
  if (!cfg) return new Response(null, { status: 404 });
  const jar = await cookies();
  const state = jar.get("icaan_cg_state")?.value;
  const verifier = jar.get("icaan_cg_verifier")?.value;
  const query = new URL(request.url).searchParams;
  const code = query.get("code");
  let dest = "/account?error=cognito";
  if (
    validNonce(state, query.get("state")) &&
    verifier &&
    /^[A-Za-z0-9_-]{43}$/.test(verifier) &&
    code &&
    code.length < 2048
  ) {
    const org = jar.get("icaan_cg_org")?.value === state;
    for (const key of ["state", "verifier", "org"])
      jar.set("icaan_cg_" + key, "", {
        path: "/api/account/cognito",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        maxAge: 0,
      });
    try {
      const data = await exchange(code, verifier);
      const { accessToken } = parseSession(data);
      const resp = await fetch(
        new URL(
          "/api/v1/account",
          process.env.API_INTERNAL_URL ?? "http://localhost:8080",
        ),
        {
          headers: { Authorization: "Bearer " + accessToken },
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        },
      );
      if (resp.status === 200) {
        await saveSession(data, "oauth-return");
        dest = org ? "/organizations" : "/account?done=1";
      }
    } catch {
      /* Never log tokens or callback parameters. */
    }
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: cfg.origin + dest,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
