"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
export function PasswordRecovery({
  mode,
  configured,
  expired = false,
}: {
  mode: "request" | "reset";
  configured: boolean;
  expired?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [show, setShow] = useState(false);
  const result = useRef<HTMLHeadingElement>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    try {
      const response = await fetch(
        mode === "request" ? "/api/account/recovery" : "/api/account/password",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            mode === "request"
              ? { email: fields.get("email") }
              : { password: fields.get("password") },
          ),
        },
      );
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error ?? "Unable to continue. Please try again.");
      form.reset();
      setDone(true);
      requestAnimationFrame(() => result.current?.focus());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="account-layout">
      <section className="form-card account-surface">
        <h1 ref={result} tabIndex={-1}>
          {done
            ? mode === "request"
              ? "Check your email"
              : "Password updated"
            : mode === "request"
              ? "Reset your password"
              : "Choose a new password"}
        </h1>
        {done ? (
          <>
            <p className="account-intro">
              {mode === "request"
                ? "If an account uses this email, you’ll receive a reset link. Open it in this browser to continue."
                : "You can now sign in with your new password."}
            </p>
            {mode === "request" && (
              <p className="muted">
                If it doesn’t arrive, check your spam folder or try another
                email address.
              </p>
            )}
            {mode === "request" && (
              <button
                className="text-button recovery-another"
                onClick={() => {
                  setDone(false);
                  setError("");
                }}
              >
                Try another email
              </button>
            )}
          </>
        ) : (
          <>
            <p className="account-intro">
              {mode === "request"
                ? "Enter your account email and we’ll send you a reset link."
                : "Use a password of 8–128 characters."}
            </p>
            {expired && (
              <p className="notice" role="alert">
                This link has expired or was opened in a different browser.
                Request a new link here.
              </p>
            )}
            {!configured && (
              <p className="notice" role="status">
                Password recovery is temporarily unavailable. Please try again
                later.
              </p>
            )}
            <form
              onSubmit={submit}
              method="post"
              action={
                mode === "request"
                  ? "/api/account/recovery"
                  : "/api/account/password"
              }
            >
              {mode === "request" ? (
                <label>
                  Email address
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    placeholder="you@example.com"
                    required
                    autoFocus
                  />
                </label>
              ) : (
                <div className="recovery-password">
                  <label htmlFor="recovery-password">New password</label>
                  <div className="password-field">
                    <input
                      id="recovery-password"
                      name="password"
                      type={show ? "text" : "password"}
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={128}
                      required
                      autoFocus
                    />
                    <button
                      type="button"
                      aria-label={show ? "Hide password" : "Show password"}
                      onClick={() => setShow(!show)}
                    >
                      {show ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>
              )}
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="button"
                disabled={busy || !configured || !ready}
              >
                {busy
                  ? "Please wait…"
                  : mode === "request"
                    ? "Send reset link"
                    : "Save new password"}
              </button>
            </form>
          </>
        )}
        <Link className="recovery-back" href="/account">
          Back to sign in
        </Link>
        {mode === "reset" && !done && (
          <Link className="recovery-back" href="/account/forgot-password">
            Request a new reset link
          </Link>
        )}
      </section>
    </div>
  );
}
