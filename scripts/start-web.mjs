import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
const root = fileURLToPath(new URL("../", import.meta.url));
try {
  process.loadEnvFile(resolve(root, ".env"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const web = resolve(root, "apps/web");
const output = resolve(web, ".next/standalone/apps/web");
cpSync(resolve(web, ".next/static"), resolve(output, ".next/static"), {
  recursive: true,
});
if (existsSync(resolve(web, "public")))
  cpSync(resolve(web, "public"), resolve(output, "public"), {
    recursive: true,
  });
const child = spawn(process.execPath, [resolve(output, "server.js")], {
  stdio: "inherit",
  env: {
    ...process.env,
    HOSTNAME: "127.0.0.1",
    PORT: process.env.WEB_PORT || "3000",
  },
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
