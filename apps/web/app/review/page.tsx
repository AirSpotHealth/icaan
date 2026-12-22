import { SiteHeader } from "@/components/site-header";
import { DashboardShell } from "@/components/dashboard-shell";
import { ReviewQueue } from "@/components/review-queue";
import { ReviewInbox } from "@/components/review-inbox";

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
        </div>
      </div>
      {problem ? (
        <section role="alert">
          <p>{problem}</p>
          <a href="/account">Sign in</a>
        </section>
      ) : (
        <>
          <ReviewInbox>
            <ReviewQueue initial={rows} initialNextCursor={nextCursor} />
          </ReviewInbox>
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
