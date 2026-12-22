"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { UIIcon } from "./ui-icon";
import styles from "./dashboard-shell.module.css";

export function DashboardShell({
  canReview = false,
  children,
}: {
  canReview?: boolean;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const items = [
    { url: "/my-readings", icon: "pulse", name: "My readings" },
    { url: "/organizations", icon: "building", name: "Organizations" },
    ...(canReview
      ? [{ url: "/review", icon: "review" as const, name: "Review" }]
      : []),
    { url: "/account", icon: "account", name: "Account" },
  ] as const;
  return (
    <div className={styles.workspace}>
      <header className={styles.bar}>
        <div className={styles.row}>
          <Link href="/" className={styles.brand} aria-label="ICAAN home">
            <UIIcon name="breeze" />
            iCAAN
          </Link>
          <nav aria-label="Main navigation">
            {items.map(({ url, icon, name }) => (
              <Link
                key={url}
                href={url}
                aria-current={path === url ? "page" : undefined}
                aria-label={url === "/review" ? "Review queue" : undefined}
              >
                <UIIcon name={icon} />
                {name}
              </Link>
            ))}
          </nav>
          <Link href="/" className={styles.explore}>
            <UIIcon name="pin" />
            Explore map
          </Link>
        </div>
      </header>
      <div className={styles.main}>{children}</div>
    </div>
  );
}
