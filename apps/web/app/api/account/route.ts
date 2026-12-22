import { forwardAuthenticatedJSON } from "@/lib/services/org-api";
import { cognitoSettings } from "@/lib/services/cognito";
import {
  authConfigured,
  authRequest,
  signOutSession,
  saveSession,
  accountStatus,
} from "@/lib/services/session";
import { sameOrigin, smallJSON, reply } from "@/lib/services/request";
import { IdentityError, resendConfirmation } from "@/lib/services/identity";
import { accountLimit, limitedResponse } from "@/lib/services/account-limits";
export async function GET() {
  try {
    const account = await accountStatus();
    return reply({
      authenticated: account !== null,
      canReview: account?.canReview ?? false,
      cognitoEnabled: !!cognitoSettings(),
      googleEnabled:
        !!cognitoSettings() ||
        (authConfigured() && process.env.ICAAN_FIXTURE_GOOGLE === "true"),
    });
  } catch {
    return reply({ error: "Unable to check sign-in. Please try again." }, 503);
  }
}
export async function POST(request: Request) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const body = await smallJSON(request);
    if (body.action === "signout") {
      if (cognitoSettings()) {
        await forwardAuthenticatedJSON("/api/v1/account/settings", "POST", {
          action: "logout",
        }).catch(() => null);
      }
      await signOutSession();
      return reply({ ok: true });
    }
    if (cognitoSettings())
      return reply({ error: "Continue through iCAAN sign-in." }, 410);
    if (!authConfigured())
      return reply(
        {
          error:
            "Account access is not connected in this preview yet. You can explore the map and prepare a reading.",
        },
        503,
      );
    const delay = accountLimit(request, "email");
    if (delay) return limitedResponse(delay);
    if (
      !["signin", "signup", "resend"].includes(String(body.action)) ||
      typeof body.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) ||
      body.email.length > 254 ||
      (body.action !== "resend" &&
        (typeof body.password !== "string" ||
          body.password.length < 8 ||
          body.password.length > 128))
    )
      return reply(
        {
          error:
            body.action === "resend"
              ? "Enter a valid email address."
              : "Enter a valid email and a password of 8–128 characters.",
        },
        400,
      );
    if (body.action === "resend") {
      try {
        await resendConfirmation(body.email);
        return reply({
          message:
            "If this account needs confirmation, a new link will arrive shortly.",
        });
      } catch (error) {
        if (error instanceof IdentityError && error.status === 429) {
          const response = reply(
            {
              error:
                "Please wait before requesting another confirmation email.",
            },
            429,
          );
          response.headers.set("Retry-After", "60");
          return response;
        }
        return reply(
          {
            error:
              "We couldn’t send the confirmation email. Please try again shortly.",
          },
          503,
        );
      }
    }
    const data = await authRequest(
      body.action === "signup" ? "signup" : "token?grant_type=password",
      { email: body.email, password: body.password },
    );
    if (body.action === "signup")
      return reply({
        message:
          "Check your email to confirm your account, then return here to sign in.",
      });
    await saveSession(data);
    return reply({ ok: true });
  } catch (error) {
    if (error instanceof IdentityError && error.status === 429) {
      const response = reply(
        { error: "Please wait a minute before trying again." },
        429,
      );
      response.headers.set("Retry-After", "60");
      return response;
    }
    return reply(
      {
        error:
          "Unable to continue. Check your details, confirm your email before signing in, or try again shortly.",
      },
      400,
    );
  }
}
