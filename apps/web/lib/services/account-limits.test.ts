import { afterEach, expect, it, vi } from "vitest";
import { accountLimit } from "./account-limits";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const request = (ip: string) =>
  new Request("https://icaan.example", {
    headers: { "X-Forwarded-For": ip },
  });

it("separates recovery from login and isolates clients behind the trusted ingress", () => {
  vi.stubEnv("TRUST_PROXY", "true");
  const now = vi.spyOn(Date, "now").mockReturnValue(1900000000000);
  for (const group of ["google", "email", "recovery", "password"] as const) {
    const first = request("192.0.2.1, 192.0.2.2");
    for (let i = 0; i < 20; i++) expect(accountLimit(first, group)).toBe(0);
    expect(accountLimit(request("192.0.2.2"), group)).toBe(60);
    expect(accountLimit(request("192.0.2.1"), group)).toBe(0);
  }
  now.mockReturnValue(1900000059999);
  expect(accountLimit(request("192.0.2.2"), "google")).toBe(1);
  now.mockReturnValue(1900000060000);
  expect(accountLimit(request("192.0.2.2"), "google")).toBe(0);
});
it("ignores forwarding from an untrusted origin", () => {
  vi.stubEnv("TRUST_PROXY", "false");
  for (let i = 0; i < 20; i++)
    expect(accountLimit(request("192.0.2." + i), "email")).toBe(0);
  expect(accountLimit(request("192.0.2.100"), "email")).toBeGreaterThan(0);
});

it("accepts a visitor IP only from the configured edge after proxy sanitisation", async () => {
  vi.stubEnv("TRUST_PROXY", "true");
  vi.stubEnv("CLOUDFLARE_PROXY_CIDRS", "192.0.2.0/24 2001:db8::/32");
  vi.resetModules();
  const { clientHeaders } = await import("./request");
  const get = (peer: string, visitor: string) =>
    clientHeaders(
      new Request("https://example.test", {
        headers: {
          "X-Forwarded-For": peer,
          "CF-Connecting-IP": visitor,
        },
      }),
    )["X-Forwarded-For"];
  expect(get("192.0.2.1", "203.0.113.1")).toBe("203.0.113.1");
  expect(get("2001:db8::1", "203.0.113.2")).toBe("203.0.113.2");
  expect(get("192.0.2.1,198.51.100.1", "203.0.113.1")).toBe("198.51.100.1");
  expect(get("192.0.2.1", "bad")).toBe("192.0.2.1");
  vi.stubEnv("TRUST_PROXY", "false");
  expect(get("192.0.2.1", "203.0.113.1")).toBeUndefined();
});
