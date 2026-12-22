import { Overview } from "./overview";
import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/dashboard-shell";

import { accountAPI, accountStatus } from "@/lib/services/session";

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
        params: { query: { limit: 100 } },
        signal: AbortSignal.timeout(8000),
      })
      .then((r) => ({
        rows: r.data,
        more: !!r.response.headers.get("X-Next-Cursor"),
      }))
      .catch(() => undefined),
    api
      .GET("/api/v1/organizations", { signal: AbortSignal.timeout(8000) })
      .then((r) => r.data)
      .catch(() => undefined),
  ]);
  return (
    <DashboardShell canReview={account.canReview}>
      <main className="workspace">
        <Overview
          recent={recent?.rows}
          more={!!recent?.more}
          orgs={orgs?.map(({ id, name, role, status }) => ({
            id,
            name,
            role,
            status,
          }))}
        />
      </main>
    </DashboardShell>
  );
}
