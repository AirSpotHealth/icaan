import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { prepareCloudflareArtifact } from "./cloudflare-artifact.mjs";

// The adapter briefly writes environment values before verification.
process.umask(0o077);

const root = fileURLToPath(new URL("../", import.meta.url));
const app = join(root, "apps/web");
const artifact = join(app, ".open-next");
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--skipNextBuild")) {
  throw Error(
    "Only --skipNextBuild is supported by the verified worker build.",
  );
}
const result = spawnSync(
  "pnpm",
  ["exec", "opennextjs-cloudflare", "build", ...args],
  {
    cwd: app,
    stdio: "inherit",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
);
try {
  // Sanitize even partial output; deployment still fails if the build failed.
  const checked = prepareCloudflareArtifact(artifact);
  if (result.error || result.status !== 0)
    throw Error("Cloudflare build failed.");
  console.log(
    `Worker verified: ${checked.modes} environment modes; ${checked.checkedCredentialValues} server credential values excluded. Configure server settings through runtime bindings.`,
  );
} catch (error) {
  rmSync(join(artifact, "worker.js"), { force: true });
  console.error(
    error instanceof Error ? error.message : "Worker verification failed.",
  );
  process.exitCode = 1;
}
