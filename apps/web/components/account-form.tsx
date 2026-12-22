"use client";
import { UIIcon } from "./ui-icon";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AccountCredentials } from "./account-credentials";
import profileStyles from "./account-profile.module.css";
export function AccountForm({
  forOrganization,
  configured,
  cognito,
  cognitoError,
  hasSession,
  canReview,
  googleEnabled,
  oauthError,
}: {
  forOrganization?: boolean;
  configured: boolean;
  cognito?: boolean;
  cognitoError?: boolean;
  hasSession: boolean;
  canReview: boolean;
  googleEnabled: boolean;
  oauthError: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmationExpired, setConfirmationExpired] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [profileStatus, setProfileStatus] = useState("");
  const [profileState, setProfileState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  useEffect(() => {
    if (!hasSession || profileState !== "loading") return;
    const controller = new AbortController();
    fetch("/api/profile", { cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error("Profile unavailable");
        const data = await r.json();
        if (controller.signal.aborted) return;
        setUsername(data.profile?.username ?? "");
        setDisplayName(data.profile?.displayName ?? "");
        setProfileState("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfileState("error");
      });
    return () => controller.abort();
  }, [hasSession, profileState]);
  const canEdit = profileState === "ready" && !busy;
  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || !username.trim()) return;
    setBusy(true);
    setProfileStatus("");
    try {
      const r = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          displayName: displayName.trim(),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error ?? "Could not save username.");
      setProfileStatus("Profile saved.");
    } catch (err) {
      setProfileStatus(
        err instanceof Error ? err.message : "Could not save username.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (location.hash) {
      const result = new URLSearchParams(location.hash.slice(1));
      setConfirmationExpired(
        result.get("error_code") === "otp_expired" ||
          result.get("error") === "access_denied",
      );
      // Never retain or adopt bearer tokens from an implicit email redirect.
      history.replaceState(null, "", location.pathname + location.search);
    }
  }, []);
  async function signout() {
    setBusy(true);
    setMessage("");
    try {
      const result = await fetch("/api/account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signout" }),
      });
      if (!result.ok) throw Error("Couldn’t sign out. Please try again.");
      location.reload();
    } catch {
      setMessage("Couldn’t sign out. Please try again.");
      setBusy(false);
    }
  }
  return (
    <div className={`account-layout${hasSession ? " account-overview" : ""}`}>
      <section className="form-card account-surface">
        {hasSession ? (
          <>
            <div className={profileStyles.header}>
              <div aria-hidden="true" className={profileStyles.avatar}>
                {(displayName.trim() || username.trim() || "")
                  .slice(0, 1)
                  .toUpperCase() || (
                  <UIIcon name="account" width={25} height={25} />
                )}
              </div>
              <div>
                <h1>{displayName.trim() || "Your account"}</h1>
                <p>
                  {username.trim()
                    ? "@" + username.trim()
                    : canReview
                      ? "Reviewer"
                      : "Contributor"}
                </p>
              </div>
              <Link href="/contribute" className={profileStyles.primaryLinkBtn}>
                Add a reading
              </Link>
            </div>
            <form onSubmit={saveProfile} className={profileStyles.profileCard}>
              <p className={profileStyles.profileCardTitle}>Public profile</p>
              {profileState === "loading" && (
                <p role="status">Loading profile…</p>
              )}
              {profileState === "error" && (
                <p role="alert">
                  Couldn’t load your profile.{" "}
                  <button
                    type="button"
                    onClick={() => setProfileState("loading")}
                  >
                    Try again
                  </button>
                </p>
              )}
              <div className={profileStyles.fieldsGrid}>
                <label>
                  Username
                  <input
                    disabled={!canEdit}
                    type="text"
                    required
                    minLength={2}
                    maxLength={40}
                    pattern="[a-zA-Z0-9._\-]+"
                    placeholder="your_username"
                    value={username}
                    onChange={(e) => {
                      setProfileStatus("");
                      setUsername(e.target.value);
                    }}
                  />
                </label>
                <label>
                  Display name (optional)
                  <input
                    disabled={!canEdit}
                    type="text"
                    maxLength={80}
                    placeholder="Your name"
                    value={displayName}
                    onChange={(e) => {
                      setProfileStatus("");
                      setDisplayName(e.target.value);
                    }}
                  />
                </label>
              </div>
              <div className={profileStyles.actionsRow}>
                <button
                  type="submit"
                  className={profileStyles.saveBtn}
                  disabled={!canEdit}
                >
                  Save profile
                </button>
                {profileStatus && (
                  <p
                    role="status"
                    className={
                      profileStatus === "Profile saved."
                        ? profileStyles.statusOk
                        : profileStyles.statusErr
                    }
                  >
                    {profileStatus}
                  </p>
                )}
              </div>
            </form>
            <div className={profileStyles.footer}>
              <button
                className={`account-signout ${profileStyles.signoutBtn}`}
                disabled={busy}
                onClick={signout}
              >
                {busy ? "Signing out…" : "Sign out"}
              </button>
              {message && (
                <p role="status" className={profileStyles.statusErr}>
                  {message}
                </p>
              )}
            </div>
          </>
        ) : (
          <AccountCredentials
            cognito={cognito}
            cognitoError={cognitoError}
            forOrganization={forOrganization}
            configured={configured}
            googleEnabled={googleEnabled}
            oauthError={oauthError}
            confirmationExpired={confirmationExpired}
          />
        )}
      </section>
    </div>
  );
}
