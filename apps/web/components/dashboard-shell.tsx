import { SiteHeader } from "./site-header";
import styles from "./dashboard-shell.module.css";

export function DashboardShell({
  canReview = false,
  children,
}: {
  canReview?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      <SiteHeader workspace canReview={canReview} />
      <div className={styles.main}>{children}</div>
    </>
  );
}
