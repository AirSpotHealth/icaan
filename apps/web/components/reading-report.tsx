"use client";
import { useState } from "react";
import type { components } from "@/lib/api.generated";
import styles from "./reading-report.module.css";
type Input = components["schemas"]["ReportInput"];
export const reasons: Record<Input["reason"], string> = {
  value: "Incorrect measurement",
  location: "Wrong location",
  time: "Incorrect time",
  duplicate: "Duplicate reading",
  privacy: "Privacy concern",
};
export function ReadingReport({
  venueId,
  revision,
}: Pick<Input, "venueId" | "revision">) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Input["reason"]>("value");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  if (sent)
    return (
      <p role="status" className={styles.note}>
        Report sent. A reviewer will check this reading.
      </p>
    );
  if (!open)
    return (
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen(true)}
      >
        Report this reading
      </button>
    );
  return (
    <form
      className={styles.form}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setMessage("");
        setBusy(true);
        try {
          const body: Input = { venueId, revision, reason };
          const response = await fetch("/api/reports", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10000),
          });
          if (response.status === 409) {
            setMessage("The reading changed. Refresh before reporting it.");
            return;
          }
          if (response.status === 429) {
            setMessage("Too many reports. Try again in a minute.");
            return;
          }
          if (!response.ok || !(await response.json()).received) throw Error();
          setSent(true);
        } catch {
          setMessage("Couldn’t send the report. Try again.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        What’s wrong with this reading?
        <select
          disabled={busy}
          value={reason}
          onChange={(e) => setReason(e.target.value as Input["reason"])}
        >
          {Object.entries(reasons).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      </label>
      {message && <p role="alert">{message}</p>}
      <div>
        <button className="button" disabled={busy}>
          {busy ? "Sending…" : "Send report"}
        </button>
        <button
          className={styles.trigger}
          disabled={busy}
          type="button"
          onClick={() => {
            setOpen(false);
            setMessage("");
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
