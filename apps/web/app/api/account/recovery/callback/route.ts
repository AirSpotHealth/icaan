import { exchangeRecovery } from "@/lib/services/recovery";
export async function GET(request: Request) {
  const ok = await exchangeRecovery(new URL(request.url).searchParams);
  const destination = ok
    ? "/account/reset-password"
    : "/account/forgot-password?error=link";
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL(
        destination,
        process.env.WEB_ORIGIN ?? "http://localhost:3000",
      ).toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
