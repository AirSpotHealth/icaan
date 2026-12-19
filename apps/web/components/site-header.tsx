"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { UIIcon } from "./ui-icon";
import styles from "./site-header.module.css";
export function SiteHeader({
  workspace = false,
  canReview = false,
}: { workspace?: boolean; canReview?: boolean } = {}) {
  const path = usePathname();
  const map =
    path === "/" || path === "/contribute" || path.startsWith("/map/");
  return (
    <header className={map ? "explore-header site-header" : styles.bar}>
      <Link
        className={map ? "icaan-brand" : styles.brand}
        href="/"
        aria-label="ICAAN home"
      >
        <span>iCAAN</span>
        {map && <span className="brand-purpose">Air map</span>}
      </Link>
      <nav
        aria-label="Main navigation"
        className={workspace ? styles.workspace : undefined}
      >
        {!map && (
          <Link className={styles.explore} href="/">
            Explore map
          </Link>
        )}
        <Link
          href="/my-readings"
          aria-current={path === "/my-readings" ? "page" : undefined}
        >
          My readings
        </Link>
        {workspace && (
          <Link
            href="/organizations"
            aria-current={path === "/organizations" ? "page" : undefined}
          >
            Organizations
          </Link>
        )}
        {canReview && (
          <Link
            href="/review"
            aria-label="Review queue"
            aria-current={path === "/review" ? "page" : undefined}
          >
            Review
          </Link>
        )}
        <Link
          href="/account"
          className={map ? "account-link" : styles.account}
          aria-label="Account"
          aria-current={path.startsWith("/account") ? "page" : undefined}
        >
          <UIIcon name="account" /> <span>Account</span>
        </Link>
      </nav>
    </header>
  );
}
