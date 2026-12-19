import { afterEach, beforeEach, expect, it, vi } from "vitest";
const { jar } = vi.hoisted(() => ({ jar: { get: vi.fn(), set: vi.fn() } }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
import { saveSession, signOutSession } from "./session";

beforeEach(() => {
  jar.get.mockReset();
  jar.set.mockReset();
  vi.stubEnv("AIRSPOT_AUTH_URL", "https://identity.example");
  vi.stubEnv("AIRSPOT_AUTH_ANON_KEY", "isolated-key");
  vi.stubEnv("WEB_ORIGIN", "https://icaan.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("persists the complete session only after validating the identity response", async () => {
  await expect(
    saveSession({ access_token: "partial", expires_in: 3600 }),
  ).rejects.toThrow();
  expect(jar.set).not.toHaveBeenCalled();
  await saveSession({
    access_token: "isolated-access",
    refresh_token: "isolated-refresh",
    expires_in: 3600,
  });
  expect(jar.set).toHaveBeenCalledWith(
    "icaan_session",
    "isolated-access",
    expect.objectContaining({
      maxAge: 3600,
      httpOnly: true,
      secure: true,
      sameSite: "strict",
    }),
  );
  expect(jar.set).toHaveBeenCalledWith(
    "icaan_refresh",
    "isolated-refresh",
    expect.objectContaining({ maxAge: 2592000, httpOnly: true, secure: true }),
  );
});

it("refreshes an expired session to revoke it, then removes both cookies", async () => {
  jar.get.mockImplementation((name) => ({
    value: name === "icaan_refresh" ? "isolated-refresh" : "expired",
  }));
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetcher);
  await signOutSession();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(String(fetcher.mock.calls[1][0])).toContain(
    "/auth/v1/logout?scope=local",
  );
  expect(fetcher.mock.calls[1][1].headers.Authorization).toBe(
    "Bearer new-access",
  );
  expect(jar.set).toHaveBeenCalledWith(
    "icaan_session",
    "",
    expect.objectContaining({ maxAge: 0 }),
  );
  expect(jar.set).toHaveBeenCalledWith(
    "icaan_refresh",
    "",
    expect.objectContaining({ maxAge: 0 }),
  );
});

it("still clears local cookies when the identity provider is unavailable", async () => {
  jar.get.mockReturnValue({ value: "isolated-refresh" });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  await expect(signOutSession()).resolves.toBeUndefined();
  expect(jar.set).toHaveBeenCalledTimes(2);
  expect(jar.set.mock.calls.every((call) => call[2].maxAge === 0)).toBe(true);
});

it("uses Lax only for cross-site OAuth returns while retaining Secure and HttpOnly", async () => {
  await saveSession(
    {
      access_token: "isolated-access",
      refresh_token: "isolated-refresh",
      expires_in: 3600,
    },
    "oauth-return",
  );
  expect(jar.set).toHaveBeenCalledTimes(2);
  for (const call of jar.set.mock.calls)
    expect(call[2]).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
});
