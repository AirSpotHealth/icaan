"use client";
import {
  usePreferences,
  initials,
  WorkspaceContext,
} from "./workspace-options";
import { useEffect, useRef, useState } from "react";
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
  const context = usePreferences();
  const { name, setName, prefs } = context;
  const [error, setError] = useState("");
  useEffect(() => {
    if (path === "/account") return;
    const controller = new AbortController();
    fetch("/api/profile", { cache: "no-store", signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.profile) setName(d.profile.displayName || d.profile.username);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [path, setName]);
  const items = [
    { url: "/dashboard", icon: "dashboard", name: "Dashboard" },
    { url: "/my-readings", icon: "pulse", name: "My readings" },
    { url: "/organizations", icon: "building", name: "Organizations" },
    ...(canReview
      ? [{ url: "/review", icon: "review" as const, name: "Review" }]
      : []),
  ] as const;
  return (
    <WorkspaceContext.Provider value={context}>
      <div
        className={styles.workspace}
        data-appearance={prefs.appearance}
        data-accent={prefs.accent}
      >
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
              <small>Workspace</small>
              {items.map(({ url, icon, name }) => (
                <div key={url}>
                  {url === "/review" && <small>Administration</small>}
                  <Link
                    prefetch={false}
                    onClick={() => setOpen(false)}
                    href={url}
                    aria-current={path === url ? "page" : undefined}
                    aria-label={url === "/review" ? "Review queue" : undefined}
                  >
                    <UIIcon name={icon} />
                    {name}
                  </Link>
                </div>
              ))}
            </nav>
            <div className={styles.bottom}>
              <Link href="/" className={styles.explore}>
                <UIIcon name="pin" />
                Explore map
              </Link>
              <Link
                prefetch={false}
                href="/account"
                aria-current={path === "/account" ? "page" : undefined}
              >
                <UIIcon name="settings" /> Settings
              </Link>
              <details className={styles.user}>
                <summary>
                  <b>{initials(name || "iCAAN")}</b>
                  <span>
                    {name || "My account"}
                    <small>{canReview ? "Reviewer" : "Contributor"}</small>
                  </span>
                  <UIIcon name="chevron" />
                </summary>
                <div>
                  <Link href="/account" prefetch={false}>
                    Account settings
                  </Link>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const r = await fetch("/api/account", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "signout" }),
                        });
                        if (!r.ok) throw Error();
                        location.assign("/account");
                      } catch {
                        setError("Sign out failed. Try again.");
                      }
                    }}
                  >
                    Sign out
                  </button>
                  {error && <p role="alert">{error}</p>}
                </div>
              </details>
            </div>
          </div>
        </header>
        <div className={styles.main}>{children}</div>
      </div>
    </WorkspaceContext.Provider>
  );
}
