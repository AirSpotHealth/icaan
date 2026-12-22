"use client";
import { useEffect, useState } from "react";

type PendingOrg = {
  id: string;
  name: string;
  category: string;
  website: string;
  region: string;
  contactEmail: string;
  description: string;
  createdAt: string;
  ownerUsername?: string;
};

export function OrgReviewPanel() {
  const [orgs, setOrgs] = useState<PendingOrg[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const [loadFailed, setLoadFailed] = useState(false);
  async function load() {
    try {
      const res = await fetch("/api/review/organizations", {
        cache: "no-store",
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!Array.isArray(data)) throw Error();
      setOrgs(data);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  if (loadFailed)
    return (
      <section role="alert">
        <p>Organization applications couldn’t load.</p>
        <button
          className="text-button"
          type="button"
          onClick={() => void load()}
        >
          Retry applications
        </button>
      </section>
    );
  if (orgs.length === 0)
    return (
      <div className="review-empty">
        <h2>No pending applications</h2>
        <button className="text-button" onClick={() => void load()}>
          Refresh applications
        </button>
      </div>
    );

  async function decide(orgId: string, decision: "approved" | "rejected") {
    setBusyId(orgId);
    setError("");
    try {
      const res = await fetch("/api/review/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgId,
          decision,
          note: (notes[orgId] ?? "").trim(),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw Error(data.error ?? "Could not save organization decision.");
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save decision.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <section
      style={{
        marginTop: 0,
        padding: "22px 24px",
        border: "1px solid #e2e8f0",
        borderRadius: 16,
        background: "#ffffff",
        boxShadow: "0 2px 8px rgba(15, 23, 42, 0.05)",
      }}
    >
      <h2 style={{ marginTop: 0, fontSize: 20, letterSpacing: "-0.02em" }}>
        Pending organization applications ({orgs.length})
      </h2>
      {error && (
        <p role="alert" style={{ color: "#b91c1c" }}>
          {error}
        </p>
      )}
      <div style={{ display: "grid", gap: "1rem" }}>
        {orgs.map((org) => (
          <article
            key={org.id}
            style={{
              padding: "16px 18px",
              border: "1px solid #e2e8f0",
              borderRadius: 12,
              background: "#f8fafc",
              display: "grid",
              gap: "0.6rem",
            }}
          >
            <div>
              <strong>{org.name}</strong> · <span>{org.category}</span>
              {org.region ? ` · ${org.region}` : ""}
              {org.ownerUsername ? ` · @${org.ownerUsername}` : ""}
            </div>
            {org.website && (
              <div style={{ fontSize: "0.88rem" }}>
                Website: <code>{org.website}</code>
              </div>
            )}
            {org.contactEmail && (
              <div style={{ fontSize: "0.88rem" }}>
                Contact: <code>{org.contactEmail}</code>
              </div>
            )}
            {org.description && <p style={{ margin: 0 }}>{org.description}</p>}
            <input
              type="text"
              maxLength={500}
              aria-label="Optional reviewer note"
              placeholder="Optional reviewer note"
              value={notes[org.id] ?? ""}
              onChange={(e) =>
                setNotes((prev) => ({ ...prev, [org.id]: e.target.value }))
              }
              style={{
                padding: "9px 12px",
                minWidth: 0,
                minHeight: 44,
                border: "1px solid #cbd5e1",
                borderRadius: 10,
                background: "#ffffff",
              }}
            />
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <button
                type="button"
                className="button"
                disabled={busyId === org.id}
                onClick={() => void decide(org.id, "approved")}
              >
                Approve organization
              </button>
              <button
                type="button"
                disabled={busyId === org.id}
                onClick={() => void decide(org.id, "rejected")}
                style={{
                  minHeight: 40,
                  padding: "0 14px",
                  border: "1px solid #fecaca",
                  borderRadius: 10,
                  background: "#ffffff",
                  color: "#b91c1c",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Decline
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
