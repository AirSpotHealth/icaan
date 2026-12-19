import { resolve } from "node:path";
try {
  process.loadEnvFile(resolve(process.cwd(), "../../.env"));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
import type { NextConfig } from "next";
const mapToken = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
if (mapToken && !mapToken.startsWith("pk.")) {
  throw new Error(
    "Mapbox browser token must be a public pk token, never a secret token",
  );
}
const config: NextConfig = {
  output: "standalone",
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=()" },
        ],
      },
    ];
  },
};
export default config;
