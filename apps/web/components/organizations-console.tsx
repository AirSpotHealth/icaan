"use client";
import { useEffect, useState, useRef } from "react";
import { UIIcon } from "./ui-icon";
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
  const [selected, choose] = useState("");
  const [tab, change] = useState("Overview");
  useEffect(() => {
    function sync() {
      const params = new URLSearchParams(location.search);
      choose(params.get("org") || "");
      change(params.get("tab") || "Overview");
    }
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  function browse(org = "", view = "Overview") {
    const query = new URLSearchParams({ org, tab: view });
    history.pushState(
      null,
      "",
      org ? "/organizations?" + query : "/organizations",
    );
    choose(org);
    change(view);
    setError("");
    setRevealedSecret(null);
    setRegistering(false);
  }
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
  const [revealedSecret, setRevealedSecret] = useState<{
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

  const selection = orgs.find((o) => o.id === selected);
  const orgList = selection ? [selection] : orgs;
  const views =
    selection?.status === "approved" && selection.role !== "viewer"
      ? ["Overview", "Devices", "API keys", "Settings"]
      : ["Overview", "Settings"];
  const view = views.includes(tab) ? tab : "Overview";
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
      browse();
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
          <h3>New device API key ({revealedSecret.orgName})</h3>
          <p className={styles.muted}>
            Save the device ID and key now. The key is shown only once.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Device ID:</strong> <code>{revealedSecret.id}</code>
          </p>
          <p style={{ margin: 0, wordBreak: "break-all" }}>
            <strong>Device API key:</strong>{" "}
            <code>{revealedSecret.secret}</code>
          </p>
          <div>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => browse(selected, "Devices")}
            >
              I have saved this key
            </button>
          </div>
        </section>
      )}

      {selection && (
        <button
          type="button"
          className={styles.back}
          disabled={!!revealedSecret}
          onClick={() => browse()}
        >
          ← All organizations
        </button>
      )}
      {orgs.length > 0 && !selection && (
        <div className={styles.register}>
          <button
            className={styles.secondaryButton}
            type="button"
            aria-expanded={registering}
            disabled={busy}
            onClick={() => setRegistering(!registering)}
          >
            <UIIcon name={registering ? "close" : "plus"} />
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

      {loading && !orgs.length ? (
        <p className={styles.muted}>Loading your organizations…</p>
      ) : (
        !registering &&
        orgList.map((org) => (
          <section key={org.id} className={styles.organization}>
            <div className={styles.identity}>
              <div className={styles.emblem}>
                <UIIcon name="building" width="20" height="20" />
              </div>
              <div className={styles.meta}>
                <div className={styles.orgName}>
                  <h2>
                    {selection ? (
                      org.name
                    ) : (
                      <button
                        className={styles.pick}
                        onClick={() => browse(org.id)}
                      >
                        {org.name}
                      </button>
                    )}
                  </h2>
                  <span data-state={org.status}>
                    {org.status ?? "unavailable"}
                  </span>
                </div>
                <div className={styles.attributes}>
                  <strong>{org.role}</strong>
                  {org.category && (
                    <span>
                      {ORG_CATEGORIES.find(
                        ([id]) => id === org.category,
                      )?.[1] ?? org.category}
                    </span>
                  )}
                  {org.region && <span>{org.region}</span>}
                </div>
              </div>
              {!selection && (
                <button
                  className={styles.manage}
                  onClick={() => browse(org.id)}
                >
                  Manage <UIIcon name="arrowRight" />
                </button>
              )}
            </div>
            {selection && (
              <nav className={styles.views} aria-label="Organization sections">
                {views.map((label) => (
                  <button
                    key={label}
                    aria-pressed={view === label}
                    disabled={!!revealedSecret}
                    onClick={() => browse(org.id, label)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            )}
            <div className={styles.content}>
              {selection && view === "Overview" && (
                <div className={styles.overview}>
                  {org.description && <p>{org.description}</p>}
                  {views.includes("Devices") && (
                    <>
                      <button onClick={() => browse(org.id, "Devices")}>
                        <UIIcon name="pulse" />
                        <span>
                          <strong>Devices</strong>
                          <small>
                            {
                              org.devices.filter((d) => !d.revoked && d.venueId)
                                .length
                            }{" "}
                            assigned ·{" "}
                            {
                              org.devices.filter(
                                (d) => !d.revoked && !d.venueId,
                              ).length
                            }{" "}
                            need a venue
                          </small>
                        </span>
                        <UIIcon name="arrowRight" />
                      </button>
                      <button onClick={() => browse(org.id, "API keys")}>
                        <UIIcon name="shield" />
                        <span>
                          <strong>API keys</strong>
                          <small>
                            {org.devices.filter((d) => !d.revoked).length}{" "}
                            active ·{" "}
                            {org.devices.filter((d) => d.revoked).length}{" "}
                            revoked
                          </small>
                        </span>
                        <UIIcon name="arrowRight" />
                      </button>
                    </>
                  )}
                  {!views.includes("Devices") && org.status === "approved" && (
                    <p>
                      Viewer access. Contact an owner to manage connections.
                    </p>
                  )}
                </div>
              )}
              {org.status === "pending" && (
                <p style={{ margin: 0, fontSize: 13, color: "#92400e" }}>
                  Pending reviewer approval. You can connect devices once
                  approved.
                </p>
              )}
              {org.status === "rejected" && (
                <p style={{ margin: 0, fontSize: 13, color: "#b91c1c" }}>
                  Application declined
                  {org.reviewNote ? `: ${org.reviewNote}` : "."}
                </p>
              )}
              {selection && (view === "Devices" || view === "API keys") && (
                <div className={styles.devices}>
                  {view === "Devices" ? (
                    <div className={styles.deviceTitle}>
                      <div>
                        <h3>Devices</h3>
                        <p className={styles.muted}>
                          Each device needs an API key and a venue.
                        </p>
                      </div>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => browse(org.id, "API keys")}
                      >
                        Manage API keys
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className={styles.deviceTitle}>
                        <div>
                          <h3>API connections</h3>
                          <p className={styles.muted}>
                            Send readings from a sensor or an app backend.
                          </p>
                        </div>
                        <a
                          href="https://github.com/AirSpotHealth/icaan/blob/main/examples/README.md"
                          target="_blank"
                          rel="noreferrer"
                        >
                          API guide ↗
                        </a>
                      </div>
                      <details className={styles.connect}>
                        <summary>
                          <UIIcon name="plus" />
                          Create API key
                        </summary>
                        <p className={styles.muted}>
                          Use one key per device. An owner must assign a venue
                          before uploads can start. Keep the key on the device
                          or your server. Never include it in a distributed app.
                        </p>
                        <div className={styles.inlineRow}>
                          <input
                            type="text"
                            className={styles.input}
                            maxLength={120}
                            aria-label="Device label"
                            placeholder="Device label, e.g. Lobby monitor"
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
                            Generate API key
                          </button>
                        </div>
                      </details>
                    </>
                  )}
                  {view === "Devices" &&
                    !org.devices.some((d) => !d.revoked) && (
                      <p className={styles.muted}>
                        Create an API key to connect your first device.
                      </p>
                    )}
                  {org.devices.length > 0 && (
                    <ul className={styles.keyList}>
                      {org.devices
                        .filter((d) => view === "API keys" || !d.revoked)
                        .map((d) => (
                          <li key={d.id}>
                            <span>
                              <strong>{d.label || "Unnamed device"}</strong> —{" "}
                              {d.revoked
                                ? "Revoked"
                                : d.venueId
                                  ? d.venueName +
                                    (d.autoPublish
                                      ? " · Automatic publication"
                                      : " · Owner review")
                                  : "Needs a venue"}
                            </span>
                            {!d.revoked && (
                              <details>
                                <summary>Device ID</summary>
                                <code>{d.id}</code>
                              </details>
                            )}
                            {view === "Devices" &&
                              !d.revoked &&
                              org.role === "owner" && (
                                <SensorSetup
                                  org={org.id}
                                  device={d}
                                  reload={load}
                                />
                              )}
                            {view === "API keys" && !d.revoked && (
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
              )}
              {selection && view === "Settings" && (
                <div className={styles.integration}>
                  <h3>Organization details</h3>
                  <p>Membership · {org.role}</p>
                  {org.contactEmail && <p>{org.contactEmail}</p>}
                  <p className={styles.muted}>Organization ID</p>
                  <code>{org.id}</code>
                  {org.website && <p>{org.website}</p>}
                  {org.description && <p>{org.description}</p>}
                  {org.status === "approved" &&
                    org.role !== "viewer" &&
                    org.handoffKeys?.some((k) => !k.revoked) && (
                      <>
                        <p>Legacy app access</p>
                        <ul className={styles.keyList}>
                          {org.handoffKeys
                            .filter((k) => !k.revoked)
                            .map((k) => (
                              <li key={k.kid}>
                                <span>{k.label || k.kid}</span>
                                <button
                                  type="button"
                                  className={styles.dangerButton}
                                  disabled={busy}
                                  onClick={() =>
                                    revokeHandoffKey(org.id, k.kid)
                                  }
                                >
                                  Revoke access
                                </button>
                              </li>
                            ))}
                        </ul>
                      </>
                    )}
                </div>
              )}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
