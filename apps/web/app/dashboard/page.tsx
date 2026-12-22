import Link from "next/link";
import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/dashboard-shell";
import { UIIcon } from "@/components/ui-icon";
import { accountAPI, accountStatus } from "@/lib/services/session";
import styles from "./page.module.css";

export const metadata = { title: "Dashboard · iCAAN" };
export default async function Dashboard() {
  const account = await accountStatus().catch(() =>
    redirect("/session-unavailable?returnTo=%2Fdashboard"),
  );
  if (!account) redirect("/account");
  const api = await accountAPI();
  const [recent, orgs] = await Promise.all([
    api
      .GET("/api/v1/submissions", {
        params: { query: { limit: 5 } },
        signal: AbortSignal.timeout(8000),
      })
      .then((r) => r.data)
      .catch(() => undefined),
    api
      .GET("/api/v1/organizations", { signal: AbortSignal.timeout(8000) })
      .then((r) => r.data)
      .catch(() => undefined),
  ]);
  return (
    <DashboardShell canReview={account.canReview}>
      <main className="workspace">
        <div className="workspace-title">
          <div>
            <h1>Dashboard</h1>
            <p>Your recent contributions and organizations.</p>
          </div>
          <Link className={`button ${styles.add}`} href="/contribute">
            <UIIcon name="plus" /> Add a reading
          </Link>
        </div>
        <div className={styles.panels}>
          <section>
            <header>
              <h2>Recent readings</h2>
              <Link href="/my-readings">
                View all <UIIcon name="arrowRight" />
              </Link>
            </header>
            {!recent ? (
              <p>Readings are temporarily unavailable.</p>
            ) : recent.length === 0 ? (
              <p>Your first reading will appear here once you submit it.</p>
            ) : (
              <ul>
                {recent.map((row) => (
                  <li key={row.id}>
                    <div>
                      <strong>{row.name}</strong>
                      <small>
                        <time dateTime={row.observedAt}>
                          {new Date(row.observedAt).toLocaleDateString(
                            "en-AU",
                            {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                              timeZone: "UTC",
                            },
                          )}
                        </time>
                        {row.co2 != null && " · " + row.co2 + " ppm"}
                      </small>
                    </div>
                    <span data-status={row.status}>{row.status}</span>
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
            ) : orgs.length === 0 ? (
              <p>
                Register an organization to connect devices and manage API keys.
              </p>
            ) : (
              <ul>
                {orgs.map((org) => (
                  <li key={org.id}>
                    <div>
                      <strong>{org.name}</strong>
                      <small>{org.role}</small>
                    </div>
                    {org.status && (
                      <span data-status={org.status}>{org.status}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </DashboardShell>
  );
}
