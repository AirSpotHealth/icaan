import type { components } from "@/lib/api.generated";
export type Reading = components["schemas"]["Submission"];
export async function readAll(signal?: AbortSignal) {
  const rows: Reading[] = [];
  const seen = new Set<string>();
  let cursor = "";
  do {
    if (seen.has(cursor)) throw Error("Repeated page");
    seen.add(cursor);
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const r = await fetch("/api/submissions?" + query, {
      signal,
      cache: "no-store",
    });
    if (!r.ok) throw Error("Readings unavailable");
    const data = await r.json();
    if (!Array.isArray(data)) throw Error("Invalid page");
    rows.push(...data);
    cursor = r.headers.get("X-Next-Cursor") || "";
  } while (cursor);
  return rows;
}
