"use client";
import Link from "next/link";
import { useState } from "react";
import type { components } from "@/lib/api.generated";
import { UIIcon } from "@/components/ui-icon";
import { useWorkspace, WorkspaceDate } from "@/components/workspace-options";
import { measurement, statusLabel } from "@/components/submission-reading";
import type { Reading } from "@/components/workspace-data";
import s from "./page.module.css";

export function Overview({
  recent,
  more,
  orgs,
}: {
  recent?: Reading[];
  more: boolean;
  orgs?: Pick<
    components["schemas"]["OrganizationSummary"],
    "id" | "name" | "role" | "status"
  >[];
}) {
  const { prefs } = useWorkspace();
  const [updates, toggle] = useState(false);
  const published = recent?.filter((r) => r.status === "published").length;
  const pending = recent?.filter((r) => r.status === "pending").length;
  const changes = recent?.filter(
    (r) => r.status === "rejected" && !r.revisedById,
  ).length;
  const notifications = [
    ...(recent || [])
      .filter(
        (r) =>
          (r.status === "published" && prefs.published) ||
          (r.status === "rejected" && !r.revisedById && prefs.rejected),
      )
      .slice(0, 5)
      .map((r) => ({
        id: r.id,
        name: r.name,
        text: statusLabel(r),
        href: "/my-readings?status=" + r.status,
      })),
    ...(orgs || [])
      .filter(
        (o) =>
          prefs.organizations &&
          (o.status === "approved" || o.status === "rejected"),
      )
      .map((o) => ({
        id: o.id,
        name: o.name,
        text:
          o.status === "approved"
            ? "Organization approved"
            : "Application declined",
        href: "/organizations?org=" + o.id,
      })),
  ];
  return (
    <>
      <div className="workspace-title">
        <div>
          <h1>Dashboard</h1>
        </div>
        <div className={s.actions}>
          <button
            aria-expanded={updates}
            aria-label="Updates"
            title="Updates"
            onClick={() => toggle(!updates)}
          >
            <UIIcon name="bell" />
          </button>
          <Link className="button" href="/contribute">
            <UIIcon name="plus" /> Add a reading
          </Link>
        </div>
      </div>
      {updates && (
        <section className={s.updates}>
          <header>
            <h2>Latest updates</h2>
            <Link href="/account?section=Notifications">Preferences</Link>
          </header>
          {notifications.length ? (
            notifications.map((n) => (
              <Link key={n.id} href={n.href}>
                {n.name}
                <small>{n.text}</small>
              </Link>
            ))
          ) : (
            <p>No updates to show.</p>
          )}
        </section>
      )}
      {recent && (
        <>
          <div className={s.stats}>
            {[
              [more ? "Latest readings" : "Total readings", recent.length, ""],
              ["Published", published, "published"],
              ["Awaiting review", pending, "pending"],
              ["Needs revision", changes, "rejected"],
            ].map(([label, count, status]) => (
              <Link
                prefetch={false}
                key={label}
                href={"/my-readings" + (status ? "?status=" + status : "")}
                data-state={status}
              >
                <small>{label}</small>
                <strong>{count}</strong>
              </Link>
            ))}
          </div>
          {more && (
            <p className={s.caption}>Counts cover your latest 100 readings.</p>
          )}
        </>
      )}
      {!!changes && (
        <Link className={s.attention} href="/my-readings?status=rejected">
          <UIIcon name="review" />
          <span>
            {changes === 1 ? "One reading needs" : changes + " readings need"} a
            revision
          </span>
          View feedback <UIIcon name="arrowRight" />
        </Link>
      )}
      <div className={s.panels}>
        <section>
          <header>
            <h2>Recent readings</h2>
            <Link href="/my-readings">
              View all <UIIcon name="arrowRight" />
            </Link>
          </header>
          {!recent ? (
            <p>Readings are temporarily unavailable.</p>
          ) : !recent.length ? (
            <p>Your first reading will appear here once you submit it.</p>
          ) : (
            <ul>
              {recent.slice(0, 5).map((row) => (
                <li key={row.id}>
                  <Link href={"/my-readings?reading=" + row.id}>
                    <div>
                      <strong>{row.name}</strong>
                      <WorkspaceDate value={row.observedAt} />
                    </div>
                    <span>{measurement(row, prefs.temperature)}</span>
                    <i
                      data-state={row.revisedById ? "pending" : row.status}
                      title={statusLabel(row)}
                      aria-label={statusLabel(row)}
                      role="img"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <header>
            <h2>Organizations</h2>
            <Link href="/organizations">
              Manage <UIIcon name="arrowRight" />
            </Link>
          </header>
          {!orgs ? (
            <p>Organizations are temporarily unavailable.</p>
          ) : !orgs.length ? (
            <p>Register a group to manage devices and API keys.</p>
          ) : (
            <ul>
              {orgs.map((org) => (
                <li key={org.id}>
                  <Link href={"/organizations?org=" + org.id}>
                    <b>
                      <UIIcon name="building" />
                    </b>
                    <div>
                      <strong>{org.name}</strong>
                      <small>
                        {org.role} · {org.status}
                      </small>
                    </div>
                    <UIIcon name="arrowRight" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
