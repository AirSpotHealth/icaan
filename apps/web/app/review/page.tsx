import { SiteHeader } from "@/components/site-header";
import { DashboardShell } from "@/components/dashboard-shell";
import { ReviewQueue } from "@/components/review-queue";
import { ReportInbox } from "@/components/report-inbox";
import { OrgReviewPanel } from "@/components/org-review-panel";
import { accountAPI } from "@/lib/services/session";
export const metadata = { title: "Review readings · ICAAN" };
export default async function Page() {
  let rows: import("@/lib/api.generated").components["schemas"]["ReviewItem"][] =
    [];
  let problem = "";
  let nextCursor = "";
  try {
    const { data, response } = await (
      await accountAPI()
    ).GET("/api/v1/review", { params: { query: { limit: 25 } } });
    if (data) {
      rows = data;
      nextCursor = response.headers.get("X-Next-Cursor") ?? "";
    } else
      problem =
        response.status === 401
          ? "Sign in with your reviewer account to continue."
          : response.status === 403
            ? "This account does not have reviewer access."
            : "The review queue could not load. Please try again.";
  } catch {
    problem = "The review queue could not load. Please try again.";
  }
  const mainContent = (
    <main className="workspace review-workspace">
      <div className="workspace-title">
        <div>
          <h1>Review readings</h1>
          <p>Check reported readings, submissions and organization applications.</p>
        </div>
      </div>
      {problem ? (
        <section role="alert">
          <p>{problem}</p>
          <a href="/account">Sign in</a>
        </section>
      ) : (
        <>
          <ReportInbox />
          <ReviewQueue initial={rows} initialNextCursor={nextCursor} />
          <OrgReviewPanel />
        </>
      )}
    </main>
  );
  return (
    <>
      {problem && <SiteHeader />}
      {!problem ? (
        <DashboardShell canReview={true}>{mainContent}</DashboardShell>
      ) : (
        mainContent
      )}
    </>
  );
}
