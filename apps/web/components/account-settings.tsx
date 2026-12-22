"use client";
import { useState } from "react";
import { useWorkspace } from "./workspace-options";
import styles from "./account-profile.module.css";
import { readAll } from "./workspace-data";

export type Identity = {
  email: string;
  provider: string;
  sessions: { id: string; name: string; lastSeen?: string; current: boolean }[];
  credit: boolean;
  preview?: boolean;
};
export const sections = [
  "Profile",
  "Security",
  "Preferences",
  "Notifications",
  "Privacy & data",
] as const;
export function SettingsPanel({
  section,
  cognito,
  identity,
  setIdentity,
}: {
  section: string;
  cognito?: boolean;
  identity?: Identity;
  setIdentity: (id: Identity) => void;
}) {
  const { prefs, update, warning } = useWorkspace();
  const [message, say] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [codeSent, sendCode] = useState(false);
  async function action(action: string, id?: string, fields?: FormData) {
    setBusy(true);
    say("");
    try {
      const r = await fetch("/api/account/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          id,
          ...(action === "delete" ? { confirmation: confirm } : {}),
          ...(fields
            ? { code: fields.get("code"), password: fields.get("password") }
            : {}),
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        say(data.error || "Please try again.");
        return;
      }
      if (action === "reset" && !identity?.preview) sendCode(true);
      if (data.signedOut || (identity?.preview && action === "delete")) {
        location.replace("/account");
        return;
      }
      if (data.identity) setIdentity(data.identity);
      say(data.message);
    } catch {
      say("Couldn’t complete this request. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    setBusy(true);
    say("");
    try {
      const [readings, profile, organizations] = await Promise.all([
        readAll(),
        ...["profile", "organizations"].map(async (resource) => {
          const r = await fetch("/api/" + resource, { cache: "no-store" });
          if (!r.ok) throw Error();
          return r.json();
        }),
      ]);
      const blob = new Blob(
        [
          JSON.stringify(
            {
              profile: profile.profile,
              readings,
              organizations: organizations.map(
                ({
                  name,
                  role,
                  status,
                }: {
                  name: string;
                  role: string;
                  status: string;
                }) => ({ name, role, status }),
              ),
              preferences: prefs,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "icaan-data.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      say("Download prepared.");
    } catch {
      say("The export couldn’t finish. Please sign in again or retry.");
    } finally {
      setBusy(false);
    }
  }
  function choice(
    title: string,
    key: "temperature" | "date" | "zone" | "appearance",
    values: string[],
  ) {
    return (
      <label className={styles.setting}>
        {title}
        <select
          value={prefs[key]}
          onChange={(e) => update({ [key]: e.target.value })}
        >
          {values.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <section className={styles.profileCard}>
      <h2 className={styles.profileCardTitle}>{section}</h2>
      {section === "Preferences" && (
        <>
          <p>
            Applies to the dashboard and your reading history in this browser.
          </p>
          {choice("Temperature", "temperature", ["°C", "°F"])}
          {choice(
            "Time zone",
            "zone",
            Array.from(
              new Set([
                "UTC",
                Intl.DateTimeFormat().resolvedOptions().timeZone,
                ...Intl.supportedValuesOf("timeZone"),
              ]),
            ),
          )}
          {choice("Date format", "date", [
            "4 Nov 2026",
            "04/11/2026",
            "11/04/2026",
          ])}
          {choice("Appearance", "appearance", ["Light", "Warm", "Contrast"])}
        </>
      )}
      {section === "Notifications" && (
        <>
          <p>Choose which updates appear on your dashboard in this browser.</p>
          {(["published", "rejected", "organizations"] as const).map(
            (key, i) => (
              <label className={styles.setting} key={key}>
                {
                  [
                    "Reading published",
                    "Reading needs changes",
                    "Organization approval or decline",
                  ][i]
                }
                <input
                  type="checkbox"
                  role="switch"
                  checked={prefs[key]}
                  onChange={(e) => update({ [key]: e.target.checked })}
                />
              </label>
            ),
          )}
        </>
      )}
      {section === "Security" && (
        <>
          <div className={styles.setting}>
            Sign-in method<strong>{identity?.provider || "iCAAN"}</strong>
          </div>
          {identity?.provider === "Google" ? (
            <p>Manage your password in your Google account.</p>
          ) : identity?.preview ? (
            <button
              className={styles.signoutBtn}
              disabled={busy}
              onClick={() => action("reset")}
            >
              Preview password reset
            </button>
          ) : identity ? (
            <>
              <p>
                Request a code for {identity.email}. Resetting your password
                signs you out of iCAAN on every device.
              </p>
              <button
                disabled={busy}
                className={styles.signoutBtn}
                onClick={() => action("reset")}
              >
                {codeSent ? "Send another code" : "Send reset code"}
              </button>
              {codeSent && (
                <form
                  className={styles.reset}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    e.currentTarget.reset();
                    void action("confirm", undefined, fields);
                  }}
                >
                  <label>
                    Email code
                    <input
                      name="code"
                      autoComplete="one-time-code"
                      required
                      maxLength={128}
                    />
                  </label>
                  <label>
                    New password
                    <input
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={256}
                      required
                    />
                  </label>
                  <button disabled={busy} className={styles.saveBtn}>
                    Reset password and sign out
                  </button>
                </form>
              )}
            </>
          ) : cognito ? (
            <p>
              Use your email code to sign in, or manage your Google password in
              your Google account.
            </p>
          ) : (
            <a href="/account/forgot-password">Reset email password</a>
          )}
          <h3>Active sessions</h3>
          {identity?.sessions?.map((session) => (
            <div key={session.id} className={styles.setting}>
              <div>
                {session.name}
                {session.lastSeen && (
                  <p>
                    Last active {new Date(session.lastSeen).toLocaleString()}
                  </p>
                )}
              </div>
              {session.current ? (
                <small>Current session</small>
              ) : (
                <button
                  className={styles.signoutBtn}
                  disabled={busy}
                  onClick={() => action("revoke", session.id)}
                >
                  Sign out device
                </button>
              )}
            </div>
          )) ?? (
            <p>Signed in on this browser. Other sessions are unavailable.</p>
          )}
        </>
      )}
      {section === "Privacy & data" && (
        <>
          {identity && (
            <label className={styles.setting}>
              Credit my profile on new public readings
              <input
                type="checkbox"
                role="switch"
                disabled={busy}
                checked={identity.credit}
                onChange={() =>
                  action("credit", identity.credit ? "off" : "on")
                }
              />
            </label>
          )}
          {identity && (
            <p>
              When enabled, your current @username appears on new published
              readings. Turning this off removes your credits, including on
              earlier readings. Organization source labels stay unchanged.
            </p>
          )}
          <div>
            <h3>Download your data</h3>
            <p>
              Save your profile, personal readings, organization memberships and
              browser preferences in one JSON file.
            </p>
          </div>
          <button disabled={busy} className={styles.saveBtn} onClick={download}>
            Download data
          </button>
          <div className={styles.danger}>
            <h3>Delete account</h3>
            {identity ? (
              <details>
                <summary>Permanently delete my account</summary>
                <p>
                  This removes your iCAAN login, profile, personal submissions,
                  private photos and memberships. Published measurements remain
                  without your username. Transfer sole ownership first. Sign in
                  again if it has been more than ten minutes. Type DELETE to
                  confirm.
                </p>
                <input
                  value={confirm}
                  aria-label="Confirm deletion"
                  autoComplete="off"
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <button
                  className={styles.signoutBtn}
                  disabled={confirm !== "DELETE" || busy}
                  onClick={() => action("delete")}
                >
                  Delete account permanently
                </button>
              </details>
            ) : (
              <a href="mailto:mail@icaan.io?subject=Account%20deletion%20request">
                Request account deletion by email
              </a>
            )}
          </div>
        </>
      )}
      {(warning || message) && <p role="status">{warning || message}</p>}
    </section>
  );
}
