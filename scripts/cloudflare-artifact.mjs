import {
  readFileSync,
  writeFileSync,
  readdirSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";

const publicVariables = new Set([
  "NEXT_PUBLIC_API_URL",
  "NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN",
]);
const modes = ["production", "development", "test"];

// OpenNext compiles monorepo .env files into this server-only module. Keep
// only the two intentional browser settings; runtime secrets belong in bindings.
export function prepareCloudflareArtifact(directory) {
  const environmentFile = join(directory, "cloudflare/next-env.mjs");
  try {
    const source = readFileSync(environmentFile, "utf8");
    const environments = new Map();
    const sensitiveValues = new Set();
    for (const line of source.trim().split("\n")) {
      const match =
        /^export const (production|development|test) = (\{.*\});$/.exec(
          line.trim(),
        );
      if (!match || environments.has(match[1]))
        throw Error("Unexpected OpenNext environment module format.");
      let values;
      try {
        values = JSON.parse(match[2]);
      } catch {
        throw Error("Invalid JSON in OpenNext environment module.");
      }
      const allowed = {};
      for (const [key, value] of Object.entries(values)) {
        if (typeof value !== "string")
          throw Error("Unexpected OpenNext environment value type.");
        if (publicVariables.has(key)) allowed[key] = value;
        else if (
          /KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL/i.test(key) &&
          value.length >= 8
        )
          sensitiveValues.add(value);
      }
      environments.set(match[1], allowed);
    }
    if (environments.size !== modes.length)
      throw Error("Incomplete OpenNext environment module.");
    writeFileSync(
      environmentFile,
      modes
        .map(
          (mode) =>
            `export const ${mode} = ${JSON.stringify(environments.get(mode))};\n`,
        )
        .join(""),
      { mode: 0o600 },
    );
    const artifactRoot = realpathSync(directory);
    function scan(folder) {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink()) {
          const target = relative(artifactRoot, realpathSync(path));
          if (target === ".." || target.startsWith("../") || isAbsolute(target))
            throw Error("Worker symlink points outside the verified artifact.");
          // pnpm package links stay inside the artifact; their target files are
          // inspected through the ordinary directory walk, without cycles.
          continue;
        }
        if (entry.isDirectory()) scan(path);
        else if (entry.isFile()) {
          const contents = readFileSync(path);
          for (const value of sensitiveValues) {
            if (contents.includes(Buffer.from(value))) {
              throw Error(
                `Server credential remains in worker artifact: ${relative(directory, path)}`,
              );
            }
          }
        }
      }
    }
    scan(directory);
    return {
      modes: environments.size,
      checkedCredentialValues: sensitiveValues.size,
    };
  } catch (error) {
    // A failed validation must not leave an entry point that can be deployed.
    rmSync(join(directory, "worker.js"), { force: true });
    throw error;
  }
}
