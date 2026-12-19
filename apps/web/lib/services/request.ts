import { BlockList, isIP } from "node:net";

const edge = new BlockList();
for (const range of (process.env.CLOUDFLARE_PROXY_CIDRS ?? "")
  .split(/\s+/)
  .filter(Boolean)) {
  const [network, bits] = range.split("/");
  edge.addSubnet(network, Number(bits), isIP(network) === 6 ? "ipv6" : "ipv4");
}

export function sameOrigin(request: Request) {
  return (
    request.headers.get("origin") ===
    (process.env.WEB_ORIGIN ?? "http://localhost:3000")
  );
}
export async function smallJSON(
  request: Request,
): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw Error("JSON required");
  const reader = request.body?.getReader();
  if (!reader) throw Error("Body required");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) {
      await reader.cancel();
      throw Error("Body too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Object required");
  return value as Record<string, unknown>;
}
export function reply(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function upstreamReply(value: unknown, source: Response) {
  const result = reply(value, source.status);
  const delay = source.headers.get("Retry-After");
  if (source.status === 429 && delay) result.headers.set("Retry-After", delay);
  return result;
}

export function clientHeaders(request: Request): Record<string, string> {
  if (process.env.TRUST_PROXY !== "true") return {};
  // Caddy replaces XFF with its socket peer. Ignore visitor headers on direct requests.
  const peer = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .at(-1)
    ?.trim();
  if (!peer || !isIP(peer)) return {};
  const visitor = request.headers.get("cf-connecting-ip")?.trim();
  const fromEdge = edge.check(peer, isIP(peer) === 6 ? "ipv6" : "ipv4");
  return {
    "X-Forwarded-For": fromEdge && visitor && isIP(visitor) ? visitor : peer,
  };
}
