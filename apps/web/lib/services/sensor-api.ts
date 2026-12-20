import { sameOrigin, smallJSON, reply, upstreamReply } from "./request";
import { forwardAuthenticatedJSON } from "./org-api";

export function validID(id: string) {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
}
export async function sensorRequest(request: Request, path: string) {
  const post = request.method === "POST";
  if (post && !sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  const body = post ? await smallJSON(request).catch(() => null) : undefined;
  if (body === null) return reply({ error: "Invalid request." }, 400);
  try {
    const { data, response } = await forwardAuthenticatedJSON(
      path,
      post ? "POST" : "GET",
      body,
    );
    return upstreamReply(data, response);
  } catch {
    return reply({ error: "Sensor service unavailable." }, 503);
  }
}
