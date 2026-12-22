"use client";
import { createContext, useContext, useEffect, useState } from "react";

export const defaults = {
  temperature: "°C",
  zone: "UTC",
  date: "4 Nov 2026",
  appearance: "Light",
  published: true,
  rejected: true,
  organizations: true,
  accent: "Mint",
};
type Options = typeof defaults;
export const WorkspaceContext = createContext({
  prefs: defaults,
  update: (_change: Partial<Options>) => {},
  name: "",
  setName: (_s: string) => {},
  warning: "",
});
export function useWorkspace() {
  return useContext(WorkspaceContext);
}
export function usePreferences() {
  const [prefs, set] = useState(defaults);
  const [name, setName] = useState("");
  const [warning, warn] = useState("");
  const key = "icaan.workspace.v1";
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
      const next = { ...defaults, ...stored };
      if (!["°C", "°F"].includes(next.temperature)) next.temperature = "°C";
      try {
        new Intl.DateTimeFormat("en", { timeZone: next.zone });
      } catch {
        next.zone = "UTC";
      }
      set(next);
    } catch {
      warn("Browser preferences could not be loaded.");
    }
  }, []);
  function update(change: Partial<Options>) {
    const next = { ...prefs, ...change };
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      warn("");
    } catch {
      warn("Changes apply only to this page. Browser storage is unavailable.");
    }
  }
  return { prefs, update, name, setName, warning };
}
export function WorkspaceDate({ value }: { value: string }) {
  const { prefs } = useWorkspace();
  const d = new Date(value);
  const timeZone = prefs.zone;
  return (
    <time dateTime={value}>
      <span>
        {d.toLocaleDateString(prefs.date === "11/04/2026" ? "en-US" : "en-AU", {
          day: prefs.date === "4 Nov 2026" ? "numeric" : "2-digit",
          month: prefs.date === "4 Nov 2026" ? "short" : "2-digit",
          year: "numeric",
          timeZone,
        })}
      </span>{" "}
      <small>
        {d.toLocaleTimeString("en-AU", {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZone,
          timeZoneName: "short",
        })}
      </small>
    </time>
  );
}
export function degrees(value: number, unit: string) {
  return (
    (unit === "°F" ? Math.round((value * 1.8 + 32) * 10) / 10 : value) +
    " " +
    unit
  );
}
export function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((n) => n[0])
      .join("")
      .toUpperCase() || "I"
  );
}
