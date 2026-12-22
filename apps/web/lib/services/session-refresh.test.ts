import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../../middleware";
import { needsRefresh, parseSession } from "./session-tokens";

const token = (seconds: number) =>
  `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })).toString("base64url")}.signature`;
const request = (
  access = token(-1),
  path = "/my-readings",
  method = "GET",
  origin = "https://icaan.example",
) =>
  new NextRequest(`https://icaan.example${path}`, {
    method,
    headers: {
      cookie: `icaan_session=${access}; icaan_refresh=isolated-refresh; unrelated=retained`,
      origin,
    },
  });
const renewed = () => ({
  access_token: token(3600),
  refresh_token: "rotated-fixture",
  expires_in: 3600,
});

beforeEach(() => {
  vi.stubEnv("ICAAN_FIXTURE_URL", "https://identity.example");
  vi.stubEnv("ICAAN_FIXTURE_KEY", "isolated-public-key");
  vi.stubEnv("WEB_ORIGIN", "https://icaan.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("renews both server request and browser cookies without exposing tokens in JSON", async () => {
  const session = renewed();
  const fetcher = vi.fn().mockResolvedValue(Response.json(session));
  vi.stubGlobal("fetch", fetcher);
  const result = await middleware(request());
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, options] = fetcher.mock.calls[0];
  expect(String(url)).toBe(
    "https://identity.example/auth/v1/token?grant_type=refresh_token",
  );
  expect(JSON.parse(options.body)).toEqual({
    refresh_token: "isolated-refresh",
  });
  expect(options.cache).toBe("no-store");
  expect(options.redirect).toBe("error");
  expect(result.headers.get("x-middleware-request-cookie")).toContain(
    `icaan_session=${session.access_token}`,
  );
  expect(result.headers.get("x-middleware-request-cookie")).toContain(
    "unrelated=retained",
  );
  expect(result.cookies.get("icaan_refresh")).toMatchObject({
    value: "rotated-fixture",
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/",
  });
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(await result.text()).toBe("");
});

it("does not refresh a usable access token, anonymous request, or account mutation", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await middleware(request(token(600)));
  await middleware(new NextRequest("https://icaan.example/account"));
  await middleware(request(token(-1), "/api/account", "POST"));
  expect(fetcher).not.toHaveBeenCalled();
});

it("renews a missing access cookie before a protected request", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(renewed())));
  const r = request();
  r.cookies.delete("icaan_session");
  const result = await middleware(r);
  expect(result.cookies.get("icaan_session")?.value).toContain("fixture.");
});

it("rejects cross-origin writes without contacting identity", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const result = await middleware(
    request(token(-1), "/api/submissions", "POST", "https://evil.example"),
  );
  expect(result.status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});

it("clears revoked sessions from the browser and forwarded request", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error_code: "refresh_token_not_found" },
          { status: 400 },
        ),
      ),
  );
  const result = await middleware(request());
  expect(result.cookies.get("icaan_refresh")?.maxAge).toBe(0);
  expect(result.cookies.get("icaan_session")?.maxAge).toBe(0);
  expect(result.headers.get("x-middleware-request-cookie")).toBe(
    "unrelated=retained",
  );
});

it.each([429, 500, 503])(
  "preserves cookies and stops writes on identity HTTP %i",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error_code: "temporary" }, { status }),
        ),
    );
    const result = await middleware(
      request(token(-1), "/api/submissions", "POST"),
    );
    expect(result.status).toBe(503);
    expect(result.headers.has("set-cookie")).toBe(false);
    expect(result.headers.has("x-middleware-next")).toBe(false);
    expect(await result.text()).not.toContain("isolated-refresh");
  },
);

it("rejects malformed identity responses without overwriting recoverable cookies", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ access_token: "partial", expires_in: 3600 }),
      ),
  );
  const result = await middleware(
    request(token(-1), "/api/submissions", "POST"),
  );
  expect(result.status).toBe(503);
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(() =>
    parseSession({ ...renewed(), refresh_token: "x".repeat(4000) }),
  ).toThrow();
});

it("treats expiry only as a renewal hint and handles invalid inputs", () => {
  expect(needsRefresh(token(30))).toBe(true);
  expect(needsRefresh(token(600))).toBe(false);
  for (const value of [undefined, "forged", "a.invalid.b", "a.bnVsbA.b"])
    expect(needsRefresh(value)).toBe(true);
});

it("serves a retry page during outages without losing the original destination", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  const result = await middleware(request());
  expect(result.status).toBe(303);
  const destination = new URL(result.headers.get("location")!);
  expect(destination.pathname).toBe("/session-unavailable");
  expect(destination.searchParams.get("returnTo")).toBe("/my-readings");
  expect(result.headers.has("set-cookie")).toBe(false);
});

it("discards old refresh cookies without exchanging them after cutover", async () => {
  vi.stubEnv(
    "ICAAN_COGNITO_DOMAIN",
    "https://example.auth.ap-southeast-2.amazoncognito.com",
  );
  vi.stubEnv("ICAAN_COGNITO_CLIENT", "client");
  vi.stubEnv("WEB_ORIGIN", "https://icaan.example");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const result = await middleware(request());
  expect(fetcher).not.toHaveBeenCalled();
  expect(result.cookies.get("icaan_refresh")?.value).toBe("");
  expect(result.cookies.get("icaan_session")?.value).toBe("");
});
