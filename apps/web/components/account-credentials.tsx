"use client";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function AccountCredentials({
  forOrganization,
  configured,
  cognito,
  cognitoError,
  googleEnabled,
  oauthError,
  confirmationExpired = false,
}: {
  forOrganization?: boolean;
  configured: boolean;
  cognito?: boolean;
  cognitoError?: boolean;
  googleEnabled: boolean;
  oauthError: boolean;
  confirmationExpired?: boolean;
}) {
  const [mode, setMode] = useState<"signin" | "signup" | "resend">("signin");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState("");
  const [confirmation, setConfirmation] = useState(false);
  const locked = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const focusAfterModeChange = useRef<"email" | "password" | null>(null);
  useLayoutEffect(() => {
    const target = focusAfterModeChange.current;
    if (target) {
      focusAfterModeChange.current = null;
      (target === "email" ? emailInput : password).current?.focus();
    }
  }, [mode, confirmation]);
  useEffect(() => {
    if (confirmationExpired) {
      setMode("resend");
      emailInput.current?.focus();
    }
  }, [confirmationExpired]);
  useEffect(() => {
    if (confirmation) heading.current?.focus();
  }, [confirmation]);
  useEffect(() => {
    if (error) errorMessage.current?.focus();
  }, [error]);

  function changeMode(
    next: "signin" | "signup" | "resend",
    focus: "email" | "password" = "email",
  ) {
    if (locked.current) return;
    focusAfterModeChange.current = focus;
    setMode(next);
    setConfirmation(false);
    setError("");
    setShow(false);
    if (password.current) password.current.value = "";
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || !configured) return;
    const fields = new FormData(event.currentTarget);
    locked.current = true;
    setBusy(true);
    setError("");
    let navigating = false;
    try {
      const response = await fetch("/api/account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: mode,
          email: fields.get("email"),
          ...(mode !== "resend" ? { password: fields.get("password") } : {}),
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (
        !response.ok ||
        (mode === "signin"
          ? data.ok !== true
          : typeof data.message !== "string")
      )
        throw Error(data.error || "Unable to continue. Please try again.");
      if (password.current) password.current.value = "";
      setShow(false);
      if (mode !== "signin") setConfirmation(true);
      else {
        navigating = true;
        location.assign(forOrganization ? "/organizations" : "/account?done=1");
      }
    } catch (e) {
      setError(
        e instanceof Error && e.name !== "TimeoutError"
          ? e.message
          : "This is taking longer than expected. Please try again.",
      );
    } finally {
      if (!navigating) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  if (cognito)
    return (
      <>
        <h1>Sign in to iCAAN</h1>
        <p className="account-intro">
          Use your email or Google to sign in or create an account.
        </p>
        {(cognitoError || oauthError) && (
          <p role="alert" className="notice">
            Sign-in was not completed. Please try again.
          </p>
        )}
        <form
          method="post"
          action={
            "/api/account/cognito?provider=google" +
            (forOrganization ? "&org=1" : "")
          }
        >
          <button className="google-button">Continue with Google</button>
        </form>
        <form
          method="post"
          action={"/api/account/cognito" + (forOrganization ? "?org=1" : "")}
        >
          <button className="button">Continue with email</button>
        </form>
        <p className="muted">
          Returning members can use an email code. New here? Choose Sign up on
          the next screen.
        </p>
        {!forOrganization && (
          <Link className="account-explore" href="/organizations">
            Register an organization
          </Link>
        )}
      </>
    );
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {confirmation
          ? "Check your email"
          : mode === "signin"
            ? "Sign in to ICAAN"
            : mode === "signup"
              ? "Create your account"
              : "Confirm your email"}
      </h1>
      {confirmation ? (
        <div className="account-confirmation">
          <p>
            {mode === "resend" ? (
              <>
                If <strong>{email}</strong> needs confirmation, a new link will
                arrive shortly.
              </>
            ) : (
              <>
                Check <strong>{email}</strong> for a confirmation link.
              </>
            )}{" "}
            Confirm your email, then come back to sign in.
          </p>
          <p className="muted">
            Already have an account? You can sign in with your existing
            password.
          </p>
          <button
            className="button"
            onClick={() => changeMode("signin", "password")}
          >
            Back to sign in
          </button>
          <button
            className="text-button"
            onClick={() => changeMode(mode === "resend" ? "resend" : "signup")}
          >
            Use a different email
          </button>
          {mode !== "resend" && (
            <button
              className="text-button"
              onClick={() => changeMode("resend")}
            >
              Send a new confirmation link
            </button>
          )}
        </div>
      ) : (
        <>
          <p className="account-intro">
            {mode === "resend"
              ? "Enter your email to request a new confirmation link."
              : "Add readings and keep track of their review."}
          </p>
          {confirmationExpired && mode === "resend" && (
            <p className="notice" role="status">
              That link has expired or already been used. If you’ve already
              confirmed your email, you can sign in.
            </p>
          )}
          {!configured && (
            <p className="notice" role="status">
              Account access is not connected in this preview yet. You can
              explore the map and prepare a reading.
            </p>
          )}
          {oauthError && (
            <p className="notice" role="alert">
              Google sign-in wasn’t completed. Please try again.
            </p>
          )}
          {mode !== "resend" && (
            <>
              <form
                action={
                  forOrganization
                    ? "/api/account/google?org=1"
                    : "/api/account/google"
                }
                method="post"
              >
                <button
                  className="google-button"
                  disabled={busy || !googleEnabled}
                >
                  Continue with Google
                </button>
              </form>
              {!googleEnabled && (
                <p className="muted">
                  Google sign-in is not connected in this preview yet.
                </p>
              )}
              <div className="auth-divider">or use your email</div>
            </>
          )}
          <form
            onSubmit={submit}
            method="post"
            action="/api/account"
            aria-busy={busy}
          >
            <label>
              Email address
              <input
                ref={emailInput}
                name="email"
                type="email"
                autoComplete="username"
                required
                maxLength={254}
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
              />
            </label>
            {mode !== "resend" && (
              <div className="credential-password">
                <label htmlFor="account-password">Password</label>
                <div className="password-field">
                  <input
                    ref={password}
                    id="account-password"
                    name="password"
                    type={show ? "text" : "password"}
                    autoComplete={
                      mode === "signin" ? "current-password" : "new-password"
                    }
                    minLength={8}
                    maxLength={128}
                    required
                    disabled={busy}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShow(!show)}
                    aria-label={show ? "Hide password" : "Show password"}
                  >
                    {show ? "Hide" : "Show"}
                  </button>
                </div>
              </div>
            )}
            {mode === "signin" && (
              <Link className="forgot-password" href="/account/forgot-password">
                Forgot password?
              </Link>
            )}
            {mode === "signup" && (
              <p className="muted">
                Use at least 8 characters. You’ll confirm your email before
                signing in.
              </p>
            )}
            {error && (
              <p
                ref={errorMessage}
                tabIndex={-1}
                className="form-error"
                role="alert"
              >
                {error}
              </p>
            )}
            <button className="button" disabled={busy || !configured}>
              {busy
                ? "Please wait…"
                : mode === "signin"
                  ? "Sign in"
                  : mode === "signup"
                    ? "Create account"
                    : "Send confirmation link"}
            </button>
          </form>
          {error && mode === "signin" && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => changeMode("resend")}
            >
              Need a confirmation email?
            </button>
          )}
          <p className="account-switch">
            {mode === "signin" ? "New to ICAAN? " : "Already have an account? "}
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() =>
                changeMode(mode === "signin" ? "signup" : "signin")
              }
            >
              {mode === "signin" ? "Create account" : "Sign in"}
            </button>
          </p>
        </>
      )}
      {!forOrganization && (
        <Link className="account-explore" href="/organizations">
          Register an organization
        </Link>
      )}
    </>
  );
}
