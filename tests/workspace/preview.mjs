// Optional loopback-only fixture for visual review. No provider credentials or database.
import { createServer, request } from "node:http";
import { randomUUID } from "node:crypto";

const host = "127.0.0.1";
let profile = { username: "reviewer", displayName: "Test Reviewer" };
const identity = {
  preview: true,
  email: "reviewer@example.test",
  provider: "Email and password",
  credit: false,
  sessions: [
    { id: "this", name: "This browser", current: true },
    { id: "other", name: "Tablet · test session", current: false },
  ],
};
const venues = [
  {
    id: randomUUID(),
    name: "Demo library",
    latitude: -33.88,
    longitude: 151.2,
  },
];
const organizations = [
  {
    id: randomUUID(),
    name: "Sensor Collective",
    role: "owner",
    category: "community",
    status: "approved",
    region: "Sydney",
    description: "Local preview organization with simulated sensors.",
    devices: [
      {
        id: randomUUID(),
        label: "Reading room",
        venueId: venues[0].id,
        venueName: venues[0].name,
        autoPublish: false,
        revoked: false,
      },
      { id: randomUUID(), label: "Lobby monitor", revoked: false },
    ],
    handoffKeys: [],
  },
];
const names = [
  "Library · reading room",
  "Community hall",
  "University library",
  "Central station",
  "Museum café",
  "Fitness centre",
  "Arts centre",
  "Market hall",
  "Local cinema",
  "Community workshop",
  "Town hall",
  "Study lounge",
];
export function decorate(rows) {
  rows.forEach((row, i) =>
    Object.assign(row, {
      name: names[i % names.length],
      observedAt: new Date(Date.now() - (i * 147 + 20) * 60000).toISOString(),
      co2: [723, 1210, 895, 678, 945, 824, 765, 577, 913, 680, 1143, 810][
        i % 12
      ],
      humidity: 46 + (i % 8),
      temperature: 21 + (i % 5),
    }),
  );
}
async function body(req) {
  let text = "";
  for await (const part of req) {
    text += part;
    if (text.length > 8192) return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
export async function handle(req, reply) {
  const path = req.url.split("?")[0];
  if (!profile) {
    reply(401, {});
    return true;
  }
  if (path === "/api/v1/profile") {
    if (req.method === "POST") {
      const data = await body(req);
      if (!/^[\w.-]{2,40}$/.test(data.username || "")) {
        reply(400, { error: { message: "Check your username." } });
        return true;
      }
      profile = {
        username: data.username,
        displayName: String(data.displayName || "").slice(0, 80),
      };
    }
    reply(200, { profile, identity });
    return true;
  }
  if (path === "/api/v1/review/organizations") {
    if (req.method === "POST") {
      const data = await body(req);
      const org = organizations.find((o) => o.id === data.orgId);
      if (org) {
        reply(403, {
          error: {
            message: "A separate reviewer must review your application.",
          },
        });
        return true;
      }
    }
    reply(200, []);
    return true;
  }
  if (path === "/api/v1/organizations") {
    if (req.method === "POST") {
      const org = {
        ...(await body(req)),
        role: "owner",
        status: "pending",
        id: randomUUID(),
        devices: [],
        handoffKeys: [],
      };
      organizations.push(org);
      reply(201, org);
    } else reply(200, organizations);
    return true;
  }
  const [, , , resource, id, kind, deviceId, operation] = path.split("/");
  if (resource !== "organizations" || kind !== "devices") return false;
  const org = organizations.find((o) => o.id === id && o.status === "approved");
  if (!org) {
    reply(403, {});
    return true;
  }
  if (!deviceId && req.method === "POST") {
    const device = {
      id: randomUUID(),
      label: (await body(req)).label || "New device",
      revoked: false,
      autoPublish: false,
    };
    org.devices.push(device);
    reply(201, { ...device, apiKey: "preview-only-" + randomUUID() });
    return true;
  }
  const device = org.devices.find((d) => d.id === deviceId && !d.revoked);
  if (!device) {
    reply(404, {});
    return true;
  }
  if (operation === "revoke" && req.method === "POST") {
    device.revoked = true;
    reply(200, { changed: true });
    return true;
  }
  if (operation === "assignment") {
    if (req.method === "GET") reply(200, { venues, pending: [] });
    else {
      const data = await body(req);
      const venue = data.venueId
        ? venues.find((v) => v.id === data.venueId)
        : {
            id: randomUUID(),
            name: data.name,
            latitude: data.latitude,
            longitude: data.longitude,
          };
      if (!venue?.name) {
        reply(400, {});
        return true;
      }
      if (!data.venueId) venues.push(venue);
      Object.assign(device, {
        venueId: venue.id,
        venueName: venue.name,
        autoPublish: data.autoPublish,
      });
      reply(200, { venueId: venue.id });
    }
    return true;
  }
  return false;
}
export function startPreview(clear) {
  const app = createServer(async (req, res) => {
    if (req.headers.host !== "127.0.0.1:3300") {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.url === "/local-preview" && profile) {
      res.writeHead(302, {
        Location: "/account",
        "Set-Cookie":
          "icaan_session=isolated-reviewer; HttpOnly; Path=/; SameSite=Strict; Max-Age=14400",
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }
    if (req.url === "/api/account/settings") {
      if (
        !profile ||
        req.method !== "POST" ||
        req.headers.origin !== "http://127.0.0.1:3300" ||
        !req.headers.cookie
          ?.split("; ")
          .includes("icaan_session=isolated-reviewer")
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      const { action, id } = await body(req);
      let message = "Updated for this preview.";
      if (action === "credit") identity.credit = id === "on";
      else if (action === "revoke")
        identity.sessions = identity.sessions.filter(
          (s) => s.current || s.id !== id,
        );
      else if (action === "delete") {
        profile = null;
        clear();
        organizations.length = 0;
        res.setHeader("Set-Cookie", "icaan_session=; Path=/; Max-Age=0");
      } else if (action === "reset")
        message = "Password reset simulated. No email was sent.";
      else {
        res.writeHead(400);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ identity, message }));
      return;
    }
    const upstream = request(
      {
        hostname: host,
        port: 3303,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(503);
      res.end("Starting the local preview");
    });
    req.pipe(upstream);
  });
  app.listen(3300, host);
  return app;
}
