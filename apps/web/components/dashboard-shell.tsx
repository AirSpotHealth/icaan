"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { UIIcon } from "./ui-icon";
import { SiteLogo } from "./site-logo";
import styles from "./dashboard-shell.module.css";

export function DashboardShell({
  canReview = false,
  children,
}: {
  canReview?: boolean;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = [
    { url: "/dashboard", icon: "dashboard", name: "Dashboard" },
    { url: "/my-readings", icon: "pulse", name: "My readings" },
    { url: "/organizations", icon: "building", name: "Organizations" },
    ...(canReview
      ? [{ url: "/review", icon: "review" as const, name: "Review" }]
      : []),
    { url: "/account", icon: "account", name: "Account" },
  ] as const;
  return (
    <div className={styles.workspace}>
      <header
        className={styles.bar}
        onKeyDown={(e) => {
          if (open && e.key === "Escape") {
            setOpen(false);
            trigger.current?.focus();
          }
        }}
      >
        <div className={styles.row}>
          <SiteLogo />
          <button
            ref={trigger}
            className={styles.toggle}
            aria-expanded={open}
            aria-controls="dashboard-nav"
            onClick={() => setOpen(!open)}
          >
            <UIIcon name={open ? "close" : "menu"} />
            {open ? "Close" : "Menu"}
          </button>
        </div>
        <div id="dashboard-nav" className={styles.links} data-open={open}>
          <nav aria-label="Main navigation">
            {items.map(({ url, icon, name }) => (
              <Link
                key={url}
                prefetch={false}
                onClick={() => setOpen(false)}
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
