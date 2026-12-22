import { cookies } from "next/headers";
import { sessionCookie } from "./session-tokens";

export function internalAPIOrigin(): string {
  return process.env.API_INTERNAL_URL ?? "http://localhost:8080";
}

export async function forwardAuthenticatedJSON(
  path: string,
  method: "GET" | "POST",
  body?: unknown,
) {
  const token = (await cookies()).get(sessionCookie)?.value;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${internalAPIOrigin()}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(
      path === "/api/v1/account/settings" ? 20000 : 10000,
    ),
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}
