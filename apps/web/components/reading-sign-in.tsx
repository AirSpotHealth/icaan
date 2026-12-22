"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./reading-dialog.module.css";
import { useReadingAuth } from "./use-reading-auth";

export function ReadingSignIn({
  busy,
  onBusy,
  onBack,
  onSignedIn,
  onGuestSubmit,
  onTitleChange,
}: {
  busy: boolean;
  onBusy: (value: boolean) => void;
  onBack: () => void;
  onSignedIn: () => Promise<void>;
  onGuestSubmit?: () => Promise<void>;
  onTitleChange: (title: string) => void;
}) {
  const guest = useRef<HTMLButtonElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [message, setMessage] = useState("");
  const google = useReadingAuth(onSignedIn);
  const disabled = busy || google.checking;
  useEffect(() => {
    onTitleChange(
      mode === "signup"
        ? "Create account"
        : onGuestSubmit
          ? "Send reading"
          : "Sign in",
    );
  }, [mode, onTitleChange, onGuestSubmit]);
  useEffect(() => {
    if (guest.current) guest.current.focus({ preventScroll: true });
    else email.current?.focus();
  }, []);
  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    onBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: mode,
          email: values.get("email"),
          password: values.get("password"),
        }),
      });
      const data = await response.json();
      if (!response.ok || (mode === "signin" && data.ok !== true))
        throw Error(
          data.error ?? "Sign-in could not be completed. Please try again.",
        );
      if (mode === "signup") {
        setMode("signin");
        setMessage(
          "Check your email to confirm your account, then sign in here. Your reading stays in this dialog.",
        );
        const password = form.elements.namedItem("password");
        if (password instanceof HTMLInputElement) {
          password.value = "";
          password.focus();
        }
        return;
      }
      form.reset();
      await onSignedIn();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Sign-in could not be completed.",
      );
    } finally {
      onBusy(false);
    }
  }
  return (
    <div className="dialog-content reading-sign-in">
      <p className="signin-context">
        {onGuestSubmit
          ? "Sign in to track your reading, or send it without an account."
          : "Sign in to send your revision for review."}
      </p>
      {onGuestSubmit && !google.waiting && mode === "signin" && (
        <div className={styles.guest}>
          <button
            type="button"
            ref={guest}
            className="button"
            disabled={disabled}
            onClick={() => void onGuestSubmit()}
          >
            Submit as guest
          </button>
        </div>
      )}
      {google.cognito === null && google.error && (
        <p role="alert">{google.error}</p>
      )}
      {google.googleEnabled && (
        <>
          <form
            action={
              google.cognito ? "/api/account/cognito" : "/api/account/google"
            }
            method="post"
            target="_blank"
            rel="noopener"
            onSubmit={google.start}
          >
            <button className="google-button" disabled={disabled}>
              {google.cognito
                ? "Continue with email or Google"
                : "Continue with Google"}
            </button>
          </form>
          {google.waiting && (
            <div className="google-return" role="status">
              <p>
                Finish sign-in in the {google.cognito ? "new" : "Google"} tab.
                When you return, we’ll submit this reading.
              </p>
              <button
                type="button"
                className="text-button"
                disabled={disabled}
                onClick={() => void google.check(true)}
              >
                {google.checking ? "Checking sign-in…" : "I’ve signed in"}
              </button>
            </div>
          )}
          {google.cognito ? (
            google.error && <p role="alert">{google.error}</p>
          ) : (
            <div className="auth-divider">or use your email</div>
          )}
        </>
      )}
      {google.cognito === false && (
        <form onSubmit={signIn}>
          <label>
            Email address
            <input
              ref={email}
              name="email"
              type="email"
              required
              autoComplete="username"
              maxLength={254}
              disabled={disabled}
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              required
              autoComplete={
                mode === "signup" ? "new-password" : "current-password"
              }
              minLength={8}
              maxLength={128}
              disabled={disabled}
            />
          </label>
          {mode === "signup" && (
            <p className="review-note">
              Use at least 8 characters. Confirm your email before signing in.
            </p>
          )}
          {message && (
            <p className="signin-message" role="status">
              {message}
            </p>
          )}
          {(error || google.error) && (
            <p className="form-error" role="alert">
              {error || google.error}
            </p>
          )}
          <button className="button submit-reading" disabled={disabled}>
            {disabled
              ? "Please wait…"
              : mode === "signup"
                ? "Create account"
                : "Sign in and submit"}
          </button>
        </form>
      )}
      <div className="signin-secondary">
        <button
          type="button"
          className="text-button"
          onClick={onBack}
          disabled={disabled}
        >
          Back to reading
        </button>
        {google.cognito === false && (
          <button
            type="button"
            className="text-button"
            disabled={disabled}
            onClick={() => {
              setMode(mode === "signin" ? "signup" : "signin");
              setError("");
              setMessage("");
              if (!onGuestSubmit) email.current?.focus();
            }}
          >
            {mode === "signin"
              ? "Create an account"
              : "Use an existing account"}
          </button>
        )}
      </div>
    </div>
  );
}
