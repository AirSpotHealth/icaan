import { clientHeaders, reply } from "./request";

// Bound client state as well as attempts. Forwarded client addresses are
// only enabled for a private origin behind a trusted, sanitising proxy.
const attempts = new Map<string, { until: number; count: number }>();
export function accountLimit(
  request: Request,
  operation: "email" | "google" | "recovery" | "password",
) {
  const now = Date.now();
  const key =
    operation + ":" + (clientHeaders(request)["X-Forwarded-For"] || "local");
  let bucket = attempts.get(key);
  if (!bucket || bucket.until <= now) {
    if (attempts.size >= 10000) {
      for (const [id, value] of attempts)
        if (value.until <= now) attempts.delete(id);
      if (attempts.size >= 10000) return 60;
    }
    bucket = { count: 0, until: now + 60000 };
    attempts.set(key, bucket);
  }
  return ++bucket.count > 20 ? Math.ceil((bucket.until - now) / 1000) : 0;
}

export function limitedResponse(delay: number) {
  const response = reply(
    { error: "Please wait a minute before trying again." },
    429,
  );
  response.headers.set("Retry-After", String(delay));
  return response;
}
