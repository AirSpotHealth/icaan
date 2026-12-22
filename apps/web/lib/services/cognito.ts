// Cognito managed login. Never infer a provider
// from a return URL or send Cognito refresh credentials to the old provider.
const prefix = "cg1.";
export const isCognitoRefresh = (value: string) => value.startsWith(prefix);
export function cognitoSettings() {
  const domain = process.env.ICAAN_COGNITO_DOMAIN;
  const client = process.env.ICAAN_COGNITO_CLIENT;
  const origin = process.env.WEB_ORIGIN;
  if (
    !domain ||
    !client ||
    !origin ||
    !/^https:\/\/[a-z0-9-]+\.auth\.ap-southeast-2\.amazoncognito\.com$/.test(
      domain,
    ) ||
    !/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
    !/^[a-z0-9]{1,128}$/.test(client)
  )
    return null;
  return {
    domain,
    client,
    origin,
    callback: origin + "/api/account/cognito/callback",
  };
}
export function authorizationUrl(
  challenge: string,
  state: string,
  google = false,
) {
  const cfg = cognitoSettings();
  if (!cfg) throw Error("Login unavailable");
  const url = new URL("/oauth2/authorize", cfg.domain);
  url.search = new URLSearchParams({
    client_id: cfg.client,
    redirect_uri: cfg.callback,
    response_type: "code",
    scope: "openid email aws.cognito.signin.user.admin",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    prompt: "login",
    ...(google ? { identity_provider: "Google" } : {}),
  }).toString();
  return url;
}
export class CognitoExpired extends Error {}
async function request(path: string, fields: Record<string, string>) {
  const cfg = cognitoSettings();
  if (!cfg) throw Error("Cognito unavailable");
  const r = await fetch(cfg.domain + path, {
    method: "POST",
    body: new URLSearchParams({ ...fields, client_id: cfg.client }),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(6000),
    redirect: "error",
    cache: "no-store",
  });
  if (!r.ok) {
    if (r.status === 400 && (await r.json()).error === "invalid_grant")
      throw new CognitoExpired();
    throw Error("Identity provider unavailable");
  }
  return r;
}
function wrap(token: unknown) {
  if (typeof token !== "string" || !token || token.length > 2800)
    throw Error("Invalid refresh credential");
  return (
    prefix +
    btoa(token).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
  );
}
function unwrap(token: string) {
  if (!isCognitoRefresh(token)) throw Error("Invalid provider");
  return atob(
    token.slice(prefix.length).replaceAll("-", "+").replaceAll("_", "/"),
  );
}
export async function exchange(code: string, verifier: string) {
  const cfg = cognitoSettings();
  if (!cfg) throw Error("Disabled");
  const r = await request("/oauth2/token", {
    grant_type: "authorization_code",
    redirect_uri: cfg.callback,
    code,
    code_verifier: verifier,
  });
  const data = await r.json();
  return { ...data, refresh_token: wrap(data.refresh_token) };
}
export async function refreshCognito(refresh: string) {
  const data = await (
    await request("/oauth2/token", {
      grant_type: "refresh_token",
      refresh_token: unwrap(refresh),
    })
  ).json();
  return {
    ...data,
    refresh_token: data.refresh_token ? wrap(data.refresh_token) : refresh,
  };
}
export async function revokeCognito(refresh: string) {
  await request("/oauth2/revoke", { token: unwrap(refresh) });
}
