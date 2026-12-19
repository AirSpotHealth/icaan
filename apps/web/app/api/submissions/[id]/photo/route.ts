import { cookies } from "next/headers";
import {
  sameOrigin,
  reply,
  clientHeaders,
  upstreamReply,
} from "@/lib/services/request";
import { internalAPIOrigin } from "@/lib/services/org-api";
import { sessionCookie } from "@/lib/services/session-tokens";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request))
    return reply({ error: "Request origin not allowed." }, 403);
  try {
    const { id } = await context.params;
    const ct = request.headers.get("content-type") ?? "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(ct)) {
      return reply({ error: "Photo must be JPEG, PNG or WebP." }, 400);
    }
    const size = Number(request.headers.get("content-length"));
    if (size > 524288)
      return reply({ error: "Photo must be at most 512 KB." }, 413);
    const reader = request.body?.getReader();
    if (!reader) return reply({ error: "Choose a photo." }, 400);
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 524288) {
        await reader.cancel();
        return reply({ error: "Photo must be at most 512 KB." }, 413);
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > 524288) {
      return reply({ error: "Photo must be at most 512 KB." }, 400);
    }
    const token = (await cookies()).get(sessionCookie)?.value;
    const headers: Record<string, string> = { "Content-Type": ct };
    Object.assign(headers, clientHeaders(request));
    const key = request.headers.get("X-Photo-Key");
    if (key) headers["X-Photo-Key"] = key;
    else if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(
      `${internalAPIOrigin()}/api/v1/submissions/${encodeURIComponent(id)}/photo`,
      {
        method: "POST",
        headers,
        body: bytes,
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      },
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return upstreamReply(
        {
          error:
            (data as { error?: { message?: string } } | null)?.error?.message ??
            "Could not upload photo.",
        },
        response,
      );
    }
    return reply(data, 201);
  } catch {
    return reply({ error: "Could not upload photo." }, 503);
  }
}
