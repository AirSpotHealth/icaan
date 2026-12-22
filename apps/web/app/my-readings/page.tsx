import { MyReadings } from "@/components/my-readings";
import Link from "next/link";
import { cookies } from "next/headers";
import { SiteHeader } from "@/components/site-header";
import { DashboardShell } from "@/components/dashboard-shell";
import {
  accountAPI,
  accountStatus,
  sessionCookie,
} from "@/lib/services/session";
export const metadata = { title: "My readings · ICAAN" };
export default async function Page() {
  const signedIn = !!(await cookies()).get(sessionCookie)?.value;
  let canReview = false;
  if (signedIn) {
    try {
      canReview = (await accountStatus())?.canReview ?? false;
    } catch {
      canReview = false;
    }
  }
  let rows: import("@/lib/api.generated").components["schemas"]["Submission"][] =
    [];
  let problem = "";
  let nextCursor = "";
  if (signedIn) {
    try {
      const { data, response } = await (
        await accountAPI()
      ).GET("/api/v1/submissions", {
        params: { query: { limit: 25 } },
        signal: AbortSignal.timeout(10000),
      });
      nextCursor = response.headers.get("X-Next-Cursor") ?? "";
      if (data) rows = data;
      else
        problem =
          response.status === 401
            ? "Your session has expired. Sign in again to see your readings."
            : "Your readings couldn’t load. Please try again.";
    } catch {
      problem = "Your readings couldn’t load. Please try again.";
    }
  }
  const mainContent = (
    <main className="workspace readings-workspace">
      <div className="workspace-title">
        <div>
          <h1>My readings</h1>
          {!signedIn && <p>Measurements you’ve shared with ICAAN.</p>}
        </div>
        {(!signedIn || rows.length > 0) && (
          <Link href="/contribute" className="button">
            Add a reading
          </Link>
        )}
      </div>
      {!signedIn ? (
        <section className="empty-state">
          <h2>Sign in to see your readings.</h2>
          <p>
            Sign in to see your submissions, their measurement details and
            review status.
          </p>
          <Link href="/account" className="button">
            Sign in or create an account
          </Link>
        </section>
      ) : problem ? (
        <section className="empty-state" role="alert">
          <h2>Your readings couldn’t load.</h2>
          <p>{problem}</p>
          <Link href="/account">Go to your account</Link>
        </section>
      ) : !rows.length ? (
        <section className="empty-state">
          <h2>No readings yet.</h2>
          <p>
            Pick a place on the map and enter a measurement from your monitor.
          </p>
          <Link href="/contribute" className="button">
            Add your first reading
          </Link>
        </section>
      ) : (
        <MyReadings initial={rows} initialCursor={nextCursor} />
      )}
    </main>
  );
  return (
    <>
      {!signedIn && <SiteHeader />}
      {signedIn ? (
        <DashboardShell canReview={canReview}>{mainContent}</DashboardShell>
      ) : (
        mainContent
      )}
    </>
  );
}
