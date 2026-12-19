"use client";
import { useEffect, useState } from "react";

export function useReadingClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function ReadingAge({ value, now }: { value: string; now: number }) {
  const age = Math.max(0, Math.floor((now - Date.parse(value)) / 60_000));
  if (!Number.isFinite(age)) return null;
  const days = Math.floor(age / 1440);
  const label =
    age < 1
      ? "Just now"
      : age < 60
        ? `${age} min ago`
        : age < 1440
          ? `${Math.floor(age / 60)} hr ago`
          : `${days} day${days === 1 ? "" : "s"} ago`;
  return (
    <time dateTime={value} title={new Date(value).toUTCString()}>
      {label}
    </time>
  );
}
