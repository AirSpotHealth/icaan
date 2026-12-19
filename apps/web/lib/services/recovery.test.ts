import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const { saved, jar } = vi.hoisted(() => {
  const saved = new Map<string, string>();
  return {
    saved,
    jar: {
      get: vi.fn((key: string) =>
        saved.has(key) ? { value: saved.get(key) } : undefined,
      ),
      set: vi.fn((key: string, value: string, options: { maxAge: number }) => {
        if (options.maxAge) saved.set(key, value);
        else saved.delete(key);
      }),
    },
  };
});
vi.mock("next/headers", () => ({ cookies: async () => jar }));
import { POST as requestReset } from "../../app/api/account/recovery/route";
import { GET as callback } from "../../app/api/account/recovery/callback/route";
import { POST as updatePassword } from "../../app/api/account/password/route";
import { recoveryCookie } from "./recovery";
const post = (
  body: unknown,
  path = "/api/account/recovery",
  origin = "https://icaan.example",
) =>
  new Request(`https://icaan.example${path}`, {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
let fetcher: ReturnType<typeof vi.fn>;
let testClock = Date.now();
beforeEach(() => {
  saved.clear();
  jar.set.mockClear();
  vi.stubEnv("PASSWORD_RECOVERY_ENABLED", "true");
  vi.stubEnv("WEB_ORIGIN", "https://icaan.example");
  vi.stubEnv("AIRSPOT_AUTH_URL", "https://identity.example");
  vi.stubEnv("AIRSPOT_AUTH_ANON_KEY", "isolated-key");
  fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  // Each case receives a fresh local limiter window.
  testClock += 60001;
  vi.spyOn(Date, "now").mockReturnValue(testClock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function begin() {
  fetcher.mockResolvedValueOnce(Response.json({}));
  const response = await requestReset(
    post({ email: "fixture@example.invalid" }),
  );
  expect(response.status).toBe(200);
  const url = new URL(String(fetcher.mock.calls[0][0]));
  return new URL(url.searchParams.get("redirect_to")!);
}
async function redeem(url: URL) {
  url.searchParams.set("code", "isolated-recovery-code");
  fetcher.mockResolvedValueOnce(
    Response.json({
      access_token: "isolated-recovery-access",
      refresh_token: "discarded-refresh",
      expires_in: 3600,
    }),
  );
  return callback(new Request(url));
}
it("binds recovery to PKCE and a fixed callback without returning secrets", async () => {
  const url = await begin();
  expect(url.origin + url.pathname).toBe(
    "https://icaan.example/api/account/recovery/callback",
  );
  const body = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(body.code_challenge_method).toBe("s256");
  expect(body.code_challenge).toBe(
    createHash("sha256")
      .update(saved.get("icaan_recovery_verifier")!)
      .digest("base64url"),
  );
  expect(jar.set).toHaveBeenCalledWith(
    "icaan_recovery_nonce",
    expect.any(String),
    expect.objectContaining({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/api/account/recovery",
    }),
  );
  const response = await redeem(url);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    "https://icaan.example/account/reset-password",
  );
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(saved.get(recoveryCookie)).toBe("isolated-recovery-access");
  expect(saved.has("icaan_session")).toBe(false);
  expect(saved.has("icaan_refresh")).toBe(false);
  expect(saved.has("icaan_recovery_verifier")).toBe(false);
  expect(jar.set).toHaveBeenCalledWith(
    recoveryCookie,
    "isolated-recovery-access",
    expect.objectContaining({
      maxAge: 600,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    }),
  );
});
it("rejects cross-origin requests and malformed input before contacting identity", async () => {
  expect(
    (
      await requestReset(
        post(
          { email: "fixture@example.invalid" },
          undefined,
          "https://other.example",
        ),
      )
    ).status,
  ).toBe(403);
  expect((await requestReset(post({ email: "invalid" }))).status).toBe(400);
  expect(
    (
      await updatePassword(
        post(
          { password: "fixture-password" },
          "/api/account/password",
          "https://other.example",
        ),
      )
    ).status,
  ).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});
it("never uses an ordinary application session as recovery proof", async () => {
  saved.set("icaan_session", "ordinary-access");
  const response = await updatePassword(post({ password: "fixture-password" }));
  expect(response.status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});
it("rejects wrong state and replay without exchanging an identity code", async () => {
  const url = await begin();
  const wrong = new URL(url);
  wrong.searchParams.set("nonce", "a".repeat(48));
  wrong.searchParams.set("code", "code");
  const rejected = await callback(new Request(wrong));
  expect(rejected.headers.get("location")).toContain("error=link");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(saved.has("icaan_recovery_verifier")).toBe(true);
  await redeem(url);
  await callback(new Request(url));
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("does not install a recovery cookie from a malformed identity response", async () => {
  const url = await begin();
  url.searchParams.set("code", "code");
  fetcher.mockResolvedValueOnce(Response.json({ access_token: "partial" }));
  expect((await callback(new Request(url))).headers.get("location")).toContain(
    "error=link",
  );
  expect(saved.has(recoveryCookie)).toBe(false);
});
it("does not reveal missing accounts in reset responses", async () => {
  fetcher.mockResolvedValueOnce(
    Response.json(
      { error_code: "user_not_found", message: "private provider details" },
      { status: 400 },
    ),
  );
  const response = await requestReset(
    post({ email: "missing@example.invalid" }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    message:
      "If an account uses this email, you’ll receive a password reset link.",
  });
});
it("keeps recovery proof during an outage and removes it on expiry", async () => {
  saved.set(recoveryCookie, "isolated-recovery-access");
  fetcher.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  expect(
    (await updatePassword(post({ password: "fixture-password" }))).status,
  ).toBe(503);
  expect(saved.has(recoveryCookie)).toBe(true);
  fetcher.mockResolvedValueOnce(
    Response.json({ error_code: "bad_jwt" }, { status: 401 }),
  );
  expect(
    (await updatePassword(post({ password: "fixture-password" }))).status,
  ).toBe(401);
  expect(saved.has(recoveryCookie)).toBe(false);
});
it("updates only the password, requests revocation and clears local credentials", async () => {
  saved.set(recoveryCookie, "isolated-recovery-access");
  saved.set("icaan_session", "old-access");
  saved.set("icaan_refresh", "old-refresh");
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "fixture" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const response = await updatePassword(
    post({
      password: "fixture-password",
      email: "ignored@example.invalid",
      app_metadata: { admin: true },
    }),
  );
  expect(await response.json()).toEqual({ ok: true });
  expect(String(fetcher.mock.calls[0][0])).toBe(
    "https://identity.example/auth/v1/user",
  );
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: "PUT",
    body: JSON.stringify({ password: "fixture-password" }),
    headers: { Authorization: "Bearer isolated-recovery-access" },
    redirect: "error",
    cache: "no-store",
  });
  expect(String(fetcher.mock.calls[1][0])).toContain("logout?scope=global");
  expect(saved.size).toBe(0);
});
it("reports password success accurately even if subsequent revocation is unavailable", async () => {
  saved.set(recoveryCookie, "isolated-recovery-access");
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "fixture" }))
    .mockRejectedValueOnce(Error("offline"));
  expect(
    (await updatePassword(post({ password: "fixture-password" }))).status,
  ).toBe(200);
  expect(saved.size).toBe(0);
});
it("does not overwrite recovery proof when requesting email fails", async () => {
  saved.set("icaan_recovery_verifier", "existing-flow");
  fetcher.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  expect(
    (await requestReset(post({ email: "fixture@example.invalid" }))).status,
  ).toBe(503);
  expect(saved.get("icaan_recovery_verifier")).toBe("existing-flow");
});

it("bounds reset requests per process without contacting identity after the limit", async () => {
  fetcher.mockImplementation(async () => Response.json({}));
  for (let i = 0; i < 20; i++) {
    expect(
      (await requestReset(post({ email: "fixture@example.invalid" }))).status,
    ).toBe(200);
  }
  const limited = await requestReset(
    post({ email: "fixture@example.invalid" }),
  );
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(fetcher).toHaveBeenCalledTimes(20);
});

it("rejects oversized JSON and weak passwords without exposing identity internals", async () => {
  expect(
    (
      await requestReset(
        post({ email: "fixture@example.invalid", extra: "x".repeat(9000) }),
      )
    ).status,
  ).toBe(400);
  saved.set(recoveryCookie, "isolated-recovery-access");
  expect((await updatePassword(post({ password: "short" }))).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(
    Response.json(
      { error_code: "weak_password", message: "private diagnostic" },
      { status: 422 },
    ),
  );
  const response = await updatePassword(post({ password: "fixture-password" }));
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("private diagnostic");
  expect(saved.has(recoveryCookie)).toBe(true);
});

it("does not send email until recovery has been explicitly enabled", async () => {
  vi.stubEnv("PASSWORD_RECOVERY_ENABLED", "false");
  const response = await requestReset(
    post({ email: "fixture@example.invalid" }),
  );
  expect(response.status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
});
