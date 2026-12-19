import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { internalAPIOrigin } from "@/lib/services/org-api";
import { sessionCookie } from "@/lib/services/session-tokens";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const token = (await cookies()).get(sessionCookie)?.value;
    if (!token) {
      return NextResponse.json({ error: "Sign in required." }, { status: 401 });
    }
    const response = await fetch(
      `${internalAPIOrigin()}/api/v1/photos/${encodeURIComponent(id)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      return NextResponse.json({ error: "Photo unavailable." }, { status: response.status });
    }
    const bytes = await response.arrayBuffer();
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": response.headers.get("content-type") ?? "image/jpeg",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Photo unavailable." }, { status: 503 });
  }
}
