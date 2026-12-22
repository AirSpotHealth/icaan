// Only the participation suite connects to an isolated loopback Go test server.
const api = process.env.ICAAN_BROWSER_API;
const preview =
  !api && process.env.ICAAN_WORKSPACE_PREVIEW === "1"
    ? await import("./preview.mjs")
    : null;
if (api && !/^http:\/\/127\.0\.0\.1:\d+$/.test(api))
  throw Error("Local API required");
let registered = false,
  confirmed = false;
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { createServer as createTLSServer } from "node:https";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
const web = resolve("apps/web/.next/standalone/apps/web");
const base = "http://127.0.0.1:3301";
const tlsDir = mkdtempSync(join(tmpdir(), "icaan-auth-fixture-"));
const cert = join(tlsDir, "cert.pem"),
  key = join(tlsDir, "key.pem");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    cert,
    "-subj",
    "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1",
    "-days",
    "1",
  ],
  { stdio: "ignore" },
);
const accessToken = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.signature`;
let refreshMode = "ok",
  refreshCalls = 0;
let recovery = {};
let confirmation = { status: 200, requests: [] };
const googleSessions = new Map(
  ["desktop", "mobile"].map((profile) => [
    "google-refresh-" + profile,
    "isolated-new-google-" + profile,
  ]),
);
let oauth = { challenge: null, callback: null, used: false, exchanges: 0 };
let submittedReadings = [];
function resetRecovery(settings = {}) {
  recovery = {
    requestMode: settings.recoveryRequestMode ?? "ok",
    passwordMode: settings.passwordMode ?? "ok",
    requests: 0,
    exchanges: 0,
    updates: 0,
    revocations: 0,
    passwordFields: [],
    callback: null,
    challenge: null,
    used: false,
  };
}
resetRecovery();
const recoveryToken = "isolated.recovery.signature";
const identity = createTLSServer(
  { key: readFileSync(key), cert: readFileSync(cert) },
  async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = new URL(req.url, "https://127.0.0.1:3302");
    const replyIdentity = (status, data) => {
      res.writeHead(status);
      res.end(JSON.stringify(data));
    };
    if (
      api &&
      req.method === "POST" &&
      ["/auth/v1/signup", "/auth/v1/token?grant_type=password"].includes(
        req.url,
      )
    ) {
      let text = "";
      for await (const chunk of req) text += chunk;
      const input = JSON.parse(text);
      if (
        input.email !== "participant@example.test" ||
        input.password !== "isolated-passphrase"
      )
        return replyIdentity(400, {});
      if (req.url === "/auth/v1/signup") {
        registered = true;
        return replyIdentity(200, {});
      }
      if (!confirmed)
        return replyIdentity(400, { error_code: "email_not_confirmed" });
      return replyIdentity(200, {
        access_token: "isolated-participant",
        refresh_token: "isolated-refresh-fixture",
        expires_in: 3600,
      });
    }
    if (path.pathname === "/auth/v1/authorize" && req.method === "GET") {
      const callback = path.searchParams.get("redirect_to");
      if (
        path.searchParams.get("provider") !== "google" ||
        path.searchParams.get("code_challenge_method") !== "s256" ||
        !callback?.startsWith(
          "http://127.0.0.1:3300/api/account/google/callback?nonce=",
        )
      )
        return replyIdentity(400, {});
      oauth.challenge = path.searchParams.get("code_challenge");
      oauth.callback = callback;
      oauth.used = false;
      res.writeHead(303, {
        Location: "http://localhost:3301/test/oauth-consent",
      });
      return res.end();
    }
    if (path.pathname === "/auth/v1/resend" && req.method === "POST") {
      let text = "";
      for await (const chunk of req) text += chunk;
      confirmation.requests.push(JSON.parse(text));
      return replyIdentity(
        confirmation.status,
        confirmation.status === 200
          ? {}
          : {
              error_code: "fixture_provider_error",
              message: "PRIVATE_UPSTREAM_DETAIL",
            },
      );
    }
    if (path.pathname === "/auth/v1/recover" && req.method === "POST") {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      recovery.requests++;
      if (recovery.requestMode === "outage") return replyIdentity(503, {});
      if (body.code_challenge_method !== "s256") return replyIdentity(400, {});
      recovery.challenge = body.code_challenge;
      recovery.callback = path.searchParams.get("redirect_to");
      recovery.used = false;
      return replyIdentity(200, {});
    }
    if (req.url === "/auth/v1/token?grant_type=pkce") {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      const challenge = createHash("sha256")
        .update(body.code_verifier ?? "")
        .digest("base64url");
      if (body.auth_code === "isolated-oauth-code") {
        oauth.exchanges++;
        if (oauth.used || !oauth.challenge || challenge !== oauth.challenge)
          return replyIdentity(400, { error_code: "bad_code_verifier" });
        oauth.used = true;
        return replyIdentity(200, {
          access_token:
            googleSessions.get(oauth.refresh) ??
            (api ? "isolated-participant" : accessToken),
          refresh_token: oauth.refresh,
          expires_in: 3600,
        });
      }
      recovery.exchanges++;
      if (
        recovery.used ||
        body.auth_code !== "isolated-recovery-code" ||
        challenge !== recovery.challenge
      )
        return replyIdentity(400, { error_code: "bad_code_verifier" });
      recovery.used = true;
      return replyIdentity(200, {
        access_token: recoveryToken,
        refresh_token: "isolated-recovery-refresh",
        expires_in: 3600,
      });
    }
    if (req.url === "/auth/v1/user" && req.method === "PUT") {
      let text = "";
      for await (const chunk of req) text += chunk;
      recovery.passwordFields = Object.keys(JSON.parse(text));
      recovery.updates++;
      if (
        req.headers.authorization !== `Bearer ${recoveryToken}` ||
        recovery.passwordMode === "expired"
      )
        return replyIdentity(401, {});
      if (recovery.passwordMode === "outage") return replyIdentity(503, {});
      if (recovery.passwordMode === "weak")
        return replyIdentity(422, { error_code: "weak_password" });
      return replyIdentity(200, { id: "isolated-recovery-user" });
    }
    if (req.url === "/auth/v1/logout?scope=global") {
      recovery.revocations++;
      res.writeHead(204);
      return res.end();
    }
    if (req.url === "/auth/v1/logout?scope=local") {
      res.writeHead(204);
      return res.end();
    }
    if (req.url !== "/auth/v1/token?grant_type=refresh_token") {
      res.writeHead(404);
      return res.end("{}");
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    refreshCalls++;
    const refresh = JSON.parse(body).refresh_token;
    const google = api && googleSessions.get(refresh);
    if (refreshMode === "outage") {
      res.writeHead(503);
      return res.end("{}");
    }
    if (
      refreshMode === "revoked" ||
      (!google &&
        !["isolated-refresh-fixture", "rotated-fixture"].includes(refresh))
    ) {
      res.writeHead(400);
      return res.end(JSON.stringify({ error_code: "refresh_token_not_found" }));
    }
    res.end(
      JSON.stringify({
        access_token: google || (api ? "isolated-participant" : accessToken),
        refresh_token: google ? refresh : "rotated-fixture",
        expires_in: 3600,
      }),
    );
  },
);
await new Promise((done) => identity.listen(3302, "127.0.0.1", done));
let ownRows = [],
  failPage = false;
let publicMetrics = true;
let canReview = true,
  accountUnavailable = false,
  accountReads = 0,
  submissionReads = 0;
let rows = [],
  decisions = [],
  failNext = false,
  failReviewPage = false;
const fixture = (n) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  subject: "11111111-1111-4111-8111-111111111111",
  name: `Isolated review fixture ${n}`,
  address: "Test fixture · not a real observation",
  latitude: -33.88,
  longitude: 151.2,
  co2: 820 + n,
  observedAt: "2026-11-04T02:00:00Z",
  createdAt: "2026-11-04T02:05:00Z",
  status: "pending",
  instrument: "Test sensor",
  notes: "Synthetic data for interface verification only.",
  temperature: 22.5,
  humidity: 0,
  ...(n === 1 ? { venueId: "22222222-2222-4222-8222-222222222222" } : {}),
});
const server = createServer(async (req, res) => {
  const reply = (status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  if (api && req.url === "/test/confirm" && req.method === "POST") {
    confirmed = registered;
    return reply(200, { confirmed });
  }
  if (req.url === "/health") return reply(200, { ok: true });
  if (req.url === "/test/reset" && req.method === "POST") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const settings = JSON.parse(text);
    registered = confirmed = false;
    resetRecovery(settings);
    confirmation = { status: settings.confirmationStatus ?? 200, requests: [] };
    oauth = {
      challenge: null,
      callback: null,
      used: false,
      exchanges: 0,
      refresh:
        api && settings.newGoogle
          ? "google-refresh-" + settings.newGoogle
          : "isolated-refresh-fixture",
    };
    submittedReadings = [];
    refreshMode = settings.refreshMode ?? "ok";
    refreshCalls = 0;
    publicMetrics = settings.publicMetrics ?? true;
    canReview = settings.canReview ?? true;
    accountUnavailable = settings.accountUnavailable ?? false;
    accountReads = 0;
    submissionReads = 0;
    rows = Array.from({ length: settings.count ?? 2 }, (_, i) =>
      fixture(i + 1),
    );
    decisions = [];
    failNext = !!settings.failNext;
    failPage = !!settings.failPage;
    failReviewPage = !!settings.failReviewPage;
    ownRows = Array.from({ length: settings.readings ?? 27 }, (_, i) => ({
      ...fixture(i + 1),
      status: i % 3 === 0 ? "published" : i % 3 === 1 ? "rejected" : "pending",
      ...(i % 3 === 0
        ? { publishedVenueId: "33333333-3333-4333-8333-333333333333" }
        : {}),
      ...(i % 3 === 1
        ? {
            reviewNote:
              "Please check the observation time. The sensor clock appears to be ahead.",
          }
        : {}),
    }));
    preview?.decorate(ownRows);
    preview?.decorate(rows);
    if (settings.correction && ownRows[1]) {
      Object.assign(ownRows[1], {
        observedAt: "2026-11-04T02:00:37.123456Z",
        temperature: 0,
        humidity: 0,
        pm25: 0,
        venueId: "22222222-2222-4222-8222-222222222222",
      });
    }
    return reply(200, { ok: true });
  }
  if (req.url === "/test/oauth-consent" && oauth.callback) {
    const callback = new URL(oauth.callback);
    callback.searchParams.set("code", "isolated-oauth-code");
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(
      `<!doctype html><p>Isolated OAuth fixture</p><a href="${callback.toString().replaceAll("&", "&amp;")}">Continue to ICAAN</a>`,
    );
  }
  if (req.url === "/test/confirmation") return reply(200, confirmation);
  if (req.url === "/test/oauth")
    return reply(200, {
      exchanges: oauth.exchanges,
      callback: oauth.callback,
      submittedReadings,
    });
  if (req.url === "/test/recovery") {
    const callback = recovery.callback ? new URL(recovery.callback) : null;
    callback?.searchParams.set("code", "isolated-recovery-code");
    return reply(200, {
      callback: callback?.toString(),
      requests: recovery.requests,
      exchanges: recovery.exchanges,
      updates: recovery.updates,
      revocations: recovery.revocations,
      passwordFields: recovery.passwordFields,
    });
  }
  if (req.url === "/test/recovery-mode" && req.method === "POST") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const settings = JSON.parse(text);
    if (settings.passwordMode) recovery.passwordMode = settings.passwordMode;
    if (settings.requestMode) recovery.requestMode = settings.requestMode;
    return reply(200, { ok: true });
  }
  if (req.url === "/test/decisions") return reply(200, decisions);
  if (req.url === "/test/identity") return reply(200, { refreshCalls });
  if (req.url === "/test/account-activity")
    return reply(200, { accountReads, submissionReads });
  const publicPath = new URL(req.url, base).pathname;
  if (publicPath === "/api/v1/venues/22222222-2222-4222-8222-222222222222")
    return reply(200, {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Isolated published location",
      address: "Browser fixture only",
      latitude: -33.88,
      longitude: 151.2,
      co2: 820,
      observedAt: "2026-11-04T02:00:00Z",
      revision: 1,
      ...(publicMetrics ? { temperature: 22.5, humidity: 0, pm25: 0 } : {}),
    });
  if (
    publicPath === "/api/v1/venues/22222222-2222-4222-8222-222222222222/history"
  )
    return reply(200, []);
  if (
    !["Bearer isolated-reviewer", `Bearer ${accessToken}`].includes(
      req.headers.authorization,
    )
  )
    return reply(req.headers.authorization ? 403 : 401, {
      error: { message: "Reviewer access required" },
    });
  if (preview && (await preview.handle(req, reply))) return;
  if (
    req.url ===
      "/api/v1/measurements/00000000-0000-4000-8000-000000000001/approval" &&
    req.method === "POST"
  ) {
    if (req.headers.authorization !== `Bearer ${accessToken}`)
      return reply(401, {});
    let body = "";
    for await (const chunk of req) body += chunk;
    decisions.push(JSON.parse(body));
    return reply(200, { changed: true, revision: 1 });
  }
  if (req.url === "/api/v1/submissions" && req.method === "POST") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    submittedReadings.push(body);
    if (body.revisesId) {
      const parent = ownRows.find((row) => row.id === body.revisesId);
      if (!parent || parent.status !== "rejected")
        return reply(400, {
          error: { message: "Only declined readings can be revised." },
        });
      if (parent.revisedById && parent.revisedById !== body.id)
        return reply(409, {
          error: {
            message: "A revision already exists. Refresh your readings.",
          },
        });
      parent.revisedById = body.id;
      if (!ownRows.some((row) => row.id === body.id)) {
        const saved = {
          ...body,
          status: "pending",
          createdAt: new Date().toISOString(),
        };
        ownRows.unshift(saved);
        rows.push({
          ...saved,
          subject: parent.subject,
          priorReviewNote: parent.reviewNote,
        });
      }
    }
    return reply(200, { id: body.id, status: "pending" });
  }
  if (req.url.startsWith("/api/v1/submissions") && req.method === "GET") {
    submissionReads++;
    const query = new URL(req.url, base).searchParams;
    const start = Number(query.get("cursor") || 0);
    const limit = Number(query.get("limit") || 100);
    if (start && failPage) {
      failPage = false;
      return reply(503, {
        error: { message: "Temporary reading-page outage. Please retry." },
      });
    }
    if (start + limit < ownRows.length)
      res.setHeader("X-Next-Cursor", String(start + limit));
    return reply(200, ownRows.slice(start, start + limit));
  }
  if (req.url === "/api/v1/organizations" && req.method === "GET")
    return reply(200, [
      {
        id: "00000000-0000-4000-8000-000000000123",
        name: "Sensor Collective",
        status: "approved",
        role: "owner",
        category: "community",
        devices: [],
        handoffKeys: [],
      },
    ]);
  if (req.url === "/api/v1/account" && req.method === "GET") {
    accountReads++;
    if (accountUnavailable)
      return reply(503, { error: { message: "Isolated account outage" } });
    return reply(200, { canReview });
  }
  if (req.url === "/api/v1/review/organizations" && req.method === "GET")
    return canReview ? reply(200, []) : reply(403, {});
  if (req.url === "/api/v1/review/reports" && req.method === "GET")
    return canReview ? reply(200, []) : reply(403, {});
  const reviewURL = new URL(req.url, base);
  if (reviewURL.pathname === "/api/v1/review" && !canReview)
    return reply(403, { error: { message: "Reviewer access required" } });
  if (reviewURL.pathname === "/api/v1/review" && req.method === "GET") {
    const cursor = reviewURL.searchParams.get("cursor") ?? "";
    const limit = Number(reviewURL.searchParams.get("limit") ?? 100);
    if (cursor && failReviewPage) {
      failReviewPage = false;
      return reply(503, {
        error: { message: "Temporary review-page outage. Please retry." },
      });
    }
    const remaining = rows.filter((row) => row.id > cursor);
    const page = remaining.slice(0, limit);
    if (remaining.length > limit)
      res.setHeader("X-Next-Cursor", page.at(-1).id);
    return reply(200, page);
  }
  if (req.url === "/api/v1/review" && req.method === "POST") {
    let text = "";
    for await (const chunk of req) text += chunk;
    const decision = JSON.parse(text);
    decisions.push(decision);
    if (failNext) {
      failNext = false;
      return reply(503, {
        error: { message: "Temporary test outage. Please retry." },
      });
    }
    rows = rows.filter(
      (row) => !(row.id === decision.id && row.subject === decision.subject),
    );
    return reply(200, {
      status: decision.decision,
      venueId: fixture(1).venueId,
    });
  }
  return reply(404, { error: { message: "Unconfigured fixture endpoint" } });
});
await new Promise((resolve) => server.listen(3301, "127.0.0.1", resolve));
cpSync(resolve("apps/web/.next/static"), resolve(web, ".next/static"), {
  recursive: true,
});
const child = spawn(process.execPath, [resolve(web, "server.js")], {
  stdio: "inherit",
  env: {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: preview ? "3303" : "3300",
    TRUST_PROXY: "true",
    API_INTERNAL_URL: api || base,
    ...(api === "http://127.0.0.1:3315"
      ? {
          ICAAN_FIXTURE_NOTICE:
            "Local test account · No emails are sent. Use code 654321 and a disposable password.",
        }
      : {}),
    WEB_ORIGIN: "http://127.0.0.1:3300",
    ICAAN_FIXTURE_URL: "https://127.0.0.1:3302",
    ICAAN_FIXTURE_KEY: "isolated-fixture-key",
    ICAAN_FIXTURE_RECOVERY: "true",
    ICAAN_FIXTURE_GOOGLE: "true",
    NODE_EXTRA_CA_CERTS: cert,
  },
});
const proxy = preview?.startPreview(() => {
  rows = [];
  ownRows = [];
  submittedReadings = [];
  decisions = [];
});
if (preview)
  await fetch(base + "/test/reset", {
    method: "POST",
    body: JSON.stringify({ readings: 12, count: 4 }),
  });
function stop() {
  child.kill("SIGTERM");
  proxy?.close();
  server.close();
  identity.close();
  setTimeout(() => {
    child.kill("SIGKILL");
    process.exit(0);
  }, 3000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.on("exit", (code) => {
  proxy?.close();
  server.close();
  identity.close();
  rmSync(tlsDir, { recursive: true, force: true });
  process.exitCode = code ?? 1;
});
