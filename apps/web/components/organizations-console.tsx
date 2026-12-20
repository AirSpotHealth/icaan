"use client";
import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import styles from "./organizations-console.module.css";

import type { components } from "@/lib/api.generated";
import { SensorSetup } from "./sensor-setup";
type OrgDevice = components["schemas"]["DeviceSummary"];

type OrgHandoffKey = {
  kid: string;
  label: string;
  algorithm: string;
  revoked: boolean;
  createdAt: string;
};

type Organization = {
  id: string;
  name: string;
  role: string;
  category?: string;
  website?: string;
  region?: string;
  contactEmail?: string;
  description?: string;
  status?: "pending" | "approved" | "rejected";
  reviewNote?: string;
  devices: OrgDevice[];
  handoffKeys: OrgHandoffKey[];
};

const ORG_CATEGORIES = [
  ["community", "Community Monitoring Project"],
  ["university", "University / Research"],
  ["school", "School"],
  ["library", "Library"],
  ["government", "Government / Public Health"],
  ["manufacturer", "Monitor Manufacturer"],
  ["venue", "Venue / Business"],
  ["other", "Other"],
] as const;

export function OrganizationsConsole({ signedIn }: { signedIn: boolean }) {
  const [registering, setRegistering] = useState(false);
  const secretPanel = useRef<HTMLElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(signedIn);
  const [error, setError] = useState("");
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgCategory, setNewOrgCategory] = useState<string>("community");
  const [newOrgWebsite, setNewOrgWebsite] = useState("");
  const [newOrgRegion, setNewOrgRegion] = useState("");
  const [newOrgEmail, setNewOrgEmail] = useState("");
  const [newOrgDesc, setNewOrgDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [deviceLabels, setDeviceLabels] = useState<Record<string, string>>({});
  const [handoffLabels, setHandoffLabels] = useState<Record<string, string>>(
    {},
  );
  const [revealedSecret, setRevealedSecret] = useState<{
    kind: "device" | "handoff";
    orgName: string;
    id: string;
    secret: string;
  } | null>(null);

  useEffect(() => {
    if (error) notice.current?.focus();
    else if (revealedSecret) secretPanel.current?.focus();
  }, [error, revealedSecret]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/organizations", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw Error(data.error ?? "Could not load organizations.");
      setOrgs(Array.isArray(data) ? data : []);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load organizations.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (signedIn) void load();
  }, [signedIn]);

  if (!signedIn) {
    return (
      <section className={styles.card}>
        <h2>Sign in to manage organizations</h2>
        <p>
          Use your own account to apply on behalf of your group. You can connect
          monitors once a reviewer approves the application.
        </p>
        <p>
          <Link
            className={styles.primaryButton}
            href="/account?next=/organizations"
          >
            Sign in or create an account
          </Link>
        </p>
      </section>
    );
  }

  async function createOrg(e: React.FormEvent) {
    e.preventDefault();
    if (newOrgName.trim().length < 2) {
      setError("Enter at least two characters for the organization name.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newOrgName.trim(),
          category: newOrgCategory,
          website: newOrgWebsite.trim(),
          region: newOrgRegion.trim(),
          contactEmail: newOrgEmail.trim(),
          description: newOrgDesc.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok)
        throw Error(data.error ?? "Could not register organization.");
      setRegistering(false);
      setNewOrgName("");
      setNewOrgWebsite("");
      setNewOrgRegion("");
      setNewOrgEmail("");
      setNewOrgDesc("");
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not register organization.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function createDeviceKey(org: Organization) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/organizations/${org.id}/devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: (deviceLabels[org.id] ?? "").trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error ?? "Could not create device key.");
      setRevealedSecret({
        kind: "device",
        orgName: org.name,
        id: data.id,
        secret: data.apiKey,
      });
      setDeviceLabels((prev) => ({ ...prev, [org.id]: "" }));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create device key.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeDevice(orgId: string, deviceId: string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/organizations/${orgId}/devices/${deviceId}/revoke`,
        { method: "POST" },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw Error(data.error ?? "Could not revoke device key.");
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke device key.");
    } finally {
      setBusy(false);
    }
  }

  async function createHandoffKey(org: Organization) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/organizations/${org.id}/handoff-keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: (handoffLabels[org.id] ?? "").trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error ?? "Could not create handoff key.");
      setRevealedSecret({
        kind: "handoff",
        orgName: org.name,
        id: data.kid,
        secret: data.secret,
      });
      setHandoffLabels((prev) => ({ ...prev, [org.id]: "" }));
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not create handoff key.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function revokeHandoffKey(orgId: string, kid: string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/organizations/${orgId}/handoff-keys/${encodeURIComponent(kid)}/revoke`,
        { method: "POST" },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw Error(data.error ?? "Could not revoke handoff key.");
      }
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not revoke handoff key.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      {error && (
        <p ref={notice} tabIndex={-1} role="alert" className={styles.alert}>
          {error}
        </p>
      )}

      {revealedSecret && (
        <section
          ref={secretPanel}
          tabIndex={-1}
          className={`${styles.card} ${styles.secretCard}`}
          role="status"
        >
          <h3>
            {revealedSecret.kind === "device"
              ? "New Device API Key"
              : "New Open Handoff Key"}{" "}
            ({revealedSecret.orgName})
          </h3>
          <p className={styles.muted}>
            Copy this secret now — it will not be displayed again.
          </p>
          <p style={{ margin: 0 }}>
            <strong>
              {revealedSecret.kind === "device" ? "Device ID" : "Key ID (kid)"}:
            </strong>{" "}
            <code>{revealedSecret.id}</code>
          </p>
          <p style={{ margin: 0, wordBreak: "break-all" }}>
            <strong>
              {revealedSecret.kind === "device"
                ? "Device API key"
                : "AES-256-GCM Secret (base64url)"}
              :
            </strong>{" "}
            <code>{revealedSecret.secret}</code>
          </p>
          <div>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => setRevealedSecret(null)}
            >
              I have saved this key
            </button>
          </div>
        </section>
      )}

      {orgs.length > 0 && (
        <div>
          <button
            className={styles.secondaryButton}
            type="button"
            aria-expanded={registering}
            disabled={busy}
            onClick={() => setRegistering(!registering)}
          >
            {registering
              ? "Close registration"
              : "Register another organization"}
          </button>
        </div>
      )}
      {((!loading && !orgs.length) || registering) && (
        <section className={styles.card}>
          <h2>Register an organization</h2>
          <p className={styles.muted}>
            Only the name and category are required. You can connect monitors
            after approval.
          </p>
          <form onSubmit={createOrg} className={styles.form}>
            <label className={styles.field}>
              Organization name
              <input
                type="text"
                className={styles.input}
                minLength={2}
                maxLength={120}
                required
                placeholder="e.g. Sydney Clean Air Network"
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
              />
            </label>
            <div className={styles.row}>
              <label className={styles.field}>
                Category
                <select
                  aria-label="Organization category"
                  className={styles.select}
                  value={newOrgCategory}
                  onChange={(e) => setNewOrgCategory(e.target.value)}
                >
                  {ORG_CATEGORIES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Country / Region (optional)
                <input
                  type="text"
                  className={styles.input}
                  maxLength={120}
                  placeholder="e.g. Australia"
                  value={newOrgRegion}
                  onChange={(e) => setNewOrgRegion(e.target.value)}
                />
              </label>
            </div>
            <div className={styles.row}>
              <label className={styles.field}>
                Website (optional)
                <input
                  type="url"
                  className={styles.input}
                  maxLength={240}
                  placeholder="https://…"
                  value={newOrgWebsite}
                  onChange={(e) => setNewOrgWebsite(e.target.value)}
                />
              </label>
              <label className={styles.field}>
                Contact email (optional)
                <input
                  type="email"
                  className={styles.input}
                  maxLength={160}
                  placeholder="contact@organization.org"
                  value={newOrgEmail}
                  onChange={(e) => setNewOrgEmail(e.target.value)}
                />
              </label>
            </div>
            <label className={styles.field}>
              Description (optional)
              <textarea
                rows={2}
                className={styles.textarea}
                maxLength={1000}
                placeholder="Briefly describe your sensors, venues, or dataset"
                value={newOrgDesc}
                onChange={(e) => setNewOrgDesc(e.target.value)}
              />
            </label>
            <div>
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={busy}
              >
                Submit organization application
              </button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <p className={styles.muted}>Loading your organizations…</p>
      ) : (
        orgs.map((org) => (
          <section key={org.id} className={styles.card}>
            <div style={{ display: "grid", gap: "6px" }}>
              <div
                className={styles.inlineRow}
                style={{ justifyContent: "space-between" }}
              >
                <h2>{org.name}</h2>
                <span
                  className={
                    org.status === "pending"
                      ? styles.badgePending
                      : org.status === "rejected"
                        ? styles.badgeRejected
                        : styles.badgeApproved
                  }
                >
                  {org.status ?? "unavailable"}
                </span>
              </div>
              <p className={styles.muted}>
                Role: <strong>{org.role}</strong>
                {org.category ? ` · ${org.category}` : ""}
                {org.region ? ` · ${org.region}` : ""} · ID:{" "}
                <code>{org.id}</code>
              </p>
              {org.status === "pending" && (
                <p style={{ margin: 0, fontSize: 13, color: "#92400e" }}>
                  Pending reviewer approval. Device API keys and Open Handoff
                  keys unlock once approved.
                </p>
              )}
              {org.status === "rejected" && (
                <p style={{ margin: 0, fontSize: 13, color: "#b91c1c" }}>
                  Application declined
                  {org.reviewNote ? `: ${org.reviewNote}` : "."}
                </p>
              )}
            </div>

            {org.status === "approved" && org.role !== "viewer" && (
              <>
                <hr className={styles.divider} />
                <div style={{ display: "grid", gap: "10px" }}>
                  <div>
                    <h3>Device API keys (automated REST uploads)</h3>
                    <p className={styles.muted}>
                      Save the key, then have the owner assign a public venue
                      before the first upload.{" "}
                      <a
                        href="https://github.com/AirSpotHealth/icaan/blob/main/docs/airgradient.md"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Connect an AirGradient monitor
                      </a>
                    </p>
                    <p className={styles.muted}>
                      Send batches to{" "}
                      <code>POST /api/v1/measurements/batches</code> using{" "}
                      <code>Authorization: Device &lt;apiKey&gt;</code>.
                    </p>
                  </div>
                  <div className={styles.inlineRow}>
                    <input
                      type="text"
                      className={styles.input}
                      maxLength={120}
                      placeholder="Device label (e.g. Lobby Aranet4)"
                      value={deviceLabels[org.id] ?? ""}
                      onChange={(e) =>
                        setDeviceLabels((prev) => ({
                          ...prev,
                          [org.id]: e.target.value,
                        }))
                      }
                    />
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy}
                      onClick={() => createDeviceKey(org)}
                    >
                      Generate device key
                    </button>
                  </div>
                  {org.devices.length > 0 && (
                    <ul className={styles.keyList}>
                      {org.devices.map((d) => (
                        <li key={d.id}>
                          <span>
                            <strong>{d.label || "Unnamed device"}</strong> (
                            <code>{d.id}</code>) —{" "}
                            {d.revoked
                              ? "Revoked"
                              : d.venueId
                                ? d.venueName +
                                  (d.autoPublish
                                    ? " · Automatic publication"
                                    : " · Owner review")
                                : "Needs a venue"}
                          </span>
                          {!d.revoked && org.role === "owner" && (
                            <SensorSetup
                              org={org.id}
                              device={d}
                              reload={load}
                            />
                          )}
                          {!d.revoked && (
                            <button
                              type="button"
                              className={styles.dangerButton}
                              disabled={busy}
                              onClick={() => revokeDevice(org.id, d.id)}
                            >
                              Revoke
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <hr className={styles.divider} />
                <div style={{ display: "grid", gap: "10px" }}>
                  <div>
                    <h3>Open mobile handoff keys (AES-256-GCM)</h3>
                    <p className={styles.muted}>
                      Let your mobile app or Live Activity launch ICAAN Map with
                      prefilled sensor readings via{" "}
                      <code>
                        /#kid=&lt;kid&gt;&amp;deviceId=&lt;enc&gt;&amp;co2=&lt;enc&gt;
                      </code>{" "}
                      (optional <code>temperature</code>, <code>humidity</code>,{" "}
                      <code>pm25</code>, <code>instrument</code>,{" "}
                      <code>ts</code>, <code>records</code>). Apps without
                      encryption can also open{" "}
                      <code>
                        /contribute?co2=742&amp;pm25=4.2&amp;instrument=Aranet4
                      </code>{" "}
                      directly.
                    </p>
                  </div>
                  <div className={styles.inlineRow}>
                    <input
                      type="text"
                      className={styles.input}
                      maxLength={120}
                      placeholder="Key label / instrument (e.g. AirSpot iOS)"
                      value={handoffLabels[org.id] ?? ""}
                      onChange={(e) =>
                        setHandoffLabels((prev) => ({
                          ...prev,
                          [org.id]: e.target.value,
                        }))
                      }
                    />
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy}
                      onClick={() => createHandoffKey(org)}
                    >
                      Generate handoff key
                    </button>
                  </div>
                  {org.handoffKeys.length > 0 && (
                    <ul className={styles.keyList}>
                      {org.handoffKeys.map((k) => (
                        <li key={k.kid}>
                          <span>
                            <strong>{k.label || "Handoff key"}</strong> (
                            <code>{k.kid}</code>, {k.algorithm}) —{" "}
                            {k.revoked ? "Revoked" : "Active"}
                          </span>
                          {!k.revoked && (
                            <button
                              type="button"
                              className={styles.dangerButton}
                              disabled={busy}
                              onClick={() => revokeHandoffKey(org.id, k.kid)}
                            >
                              Revoke
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </section>
        ))
      )}
    </div>
  );
}
