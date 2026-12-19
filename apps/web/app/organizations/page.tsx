import { SiteHeader } from "@/components/site-header";
import { OrganizationsConsole } from "@/components/organizations-console";
import { DashboardShell } from "@/components/dashboard-shell";
import { accountStatus } from "@/lib/services/session";
import styles from "@/components/organizations-console.module.css";

export const metadata = { title: "Organizations · ICAAN" };

export default async function OrganizationsPage() {
  let account = null;
  try {
    account = await accountStatus();
  } catch {
    account = null;
  }
  const signedIn = account !== null;
  const content = (
    <main className="workspace">
      <div className={styles.shell} style={{ maxWidth: "none", padding: 0 }}>
        <header className={styles.intro}>
          <h1>Organizations</h1>
          <p>Register your group or manage its sensor keys.</p>
        </header>
        <OrganizationsConsole signedIn={signedIn} />
      </div>
    </main>
  );
  return (
    <>
      {!signedIn && <SiteHeader />}
      {signedIn ? (
        <DashboardShell canReview={account?.canReview ?? false}>
          {content}
        </DashboardShell>
      ) : (
        content
      )}
    </>
  );
}
