"use client";
import { useState } from "react";
import { ReportInbox } from "./report-inbox";
import { OrgReviewPanel } from "./org-review-panel";
import styles from "./account-profile.module.css";
export function ReviewInbox({ children }: { children: React.ReactNode }) {
  const [tab, set] = useState(0);
  return (
    <>
      <nav aria-label="Review sections" className={styles.tabs}>
        {["Readings", "Reports", "Applications"].map((name, index) => (
          <button
            key={name}
            aria-pressed={tab === index}
            onClick={() => set(index)}
          >
            {name}
          </button>
        ))}
      </nav>
      <div hidden={tab !== 0}>{children}</div>
      <div hidden={tab !== 1}>
        <ReportInbox />
      </div>
      <div hidden={tab !== 2}>
        <OrgReviewPanel />
      </div>
    </>
  );
}
