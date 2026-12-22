import { afterEach, test, expect, vi } from "vitest";
import {
  authorizationUrl,
  cognitoSettings,
  exchange,
  refreshCognito,
  revokeCognito,
  CognitoExpired,
} from "./cognito";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function setup() {
  vi.stubEnv("WEB_ORIGIN", "https://example.org");
  vi.stubEnv("ICAAN_COGNITO_CLIENT", "client");
  vi.stubEnv(
    "ICAAN_COGNITO_DOMAIN",
    "https://example.auth.ap-southeast-2.amazoncognito.com",
  );
}
test("authorization binds state, PKCE and registered redirect", () => {
  setup();
  const url = authorizationUrl("challenge", "state");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    state: "state",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    redirect_uri: "https://example.org/api/account/cognito/callback",
    response_type: "code",
  });
  vi.stubEnv(
    "ICAAN_COGNITO_DOMAIN",
    "https://example.auth.ap-southeast-2.amazoncognito.com.invalid",
  );
  expect(cognitoSettings()).toBeNull();
});
test("keeps the refresh token when Cognito only renews access and revokes it on logout", async () => {
  setup();
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ refresh_token: "a+b/c==" }))
    .mockResolvedValueOnce(Response.json({ access_token: "new" }))
    .mockResolvedValueOnce(new Response(""));
  vi.stubGlobal("fetch", request);
  const grant = await exchange("test", "verifier");
  const renewed = await refreshCognito(grant.refresh_token);
  expect(renewed.refresh_token).toEqual(grant.refresh_token);
  expect(request.mock.calls[1][1].body.get("refresh_token")).toBe("a+b/c==");
  await revokeCognito(renewed.refresh_token);
  expect(request.mock.calls[2][1].body.get("token")).toBe("a+b/c==");
  await expect(refreshCognito("other")).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(3);
});
test("revoked refresh credentials expire locally", async () => {
  setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: "invalid_grant" }, { status: 400 }),
      ),
  );
  await expect(refreshCognito("cg1.YWJj")).rejects.toBeInstanceOf(
    CognitoExpired,
  );
});

test("Google uses the same Cognito client and code flow", () => {
  setup();
  const url = authorizationUrl("challenge", "state", true);
  expect(url.searchParams.get("identity_provider")).toBe("Google");
  expect(
    authorizationUrl("challenge", "state").searchParams.has(
      "identity_provider",
    ),
  ).toBe(false);
});
