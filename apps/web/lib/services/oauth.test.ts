import { expect, it } from "vitest";
import { createPKCE, validNonce, googleAuthorizeURL } from "./oauth";
it("binds the code exchange to a random browser verifier and nonce", () => {
  const a = createPKCE(),
    b = createPKCE();
  expect(a.verifier).not.toBe(b.verifier);
  expect(a.verifier).toHaveLength(43);
  expect(a.challenge).toHaveLength(43);
  expect(validNonce(a.nonce, b.nonce)).toBe(false);
  expect(validNonce(undefined, a.nonce)).toBe(false);
  expect(validNonce(a.nonce, a.nonce)).toBe(true);
  expect(validNonce(a.nonce, "é".repeat(48))).toBe(false);
});
it("uses a fixed Google provider and local callback rather than arbitrary redirects", () => {
  const f = createPKCE();
  const url = googleAuthorizeURL(
    "https://preview.example",
    "http://localhost:3000",
    f.challenge,
    f.nonce,
  );
  expect(url.searchParams.get("provider")).toBe("google");
  expect(url.searchParams.get("code_challenge_method")).toBe("s256");
  expect(new URL(url.searchParams.get("redirect_to")!).pathname).toBe(
    "/api/account/google/callback",
  );
  expect(url.toString()).not.toContain(f.verifier);
  expect(() =>
    googleAuthorizeURL(
      "http://unsafe.example",
      "http://localhost",
      f.challenge,
      f.nonce,
    ),
  ).toThrow();
});
