import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCloudflareArtifact } from "../../scripts/cloudflare-artifact.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "icaan-worker-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "cloudflare"));
  writeFileSync(join(root, "worker.js"), "// Isolated worker fixture");
  const values = {
    NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: "pk.isolated-public-fixture",
    NEXT_PUBLIC_API_URL: "https://api.example.test",
    DATABASE_URL: "postgres://isolated-password-fixture",
    GEOAPIFY_API_KEY: "isolated-geoapify-fixture",
    AIRSPOT_AUTH_ANON_KEY: "isolated-auth-fixture",
    GOOGLE_AUTH_ENABLED: "true",
    AIRSPOT_AUTH_URL: "https://identity.example.test",
  };
  writeFileSync(
    join(root, "cloudflare/next-env.mjs"),
    ["production", "development", "test"]
      .map((mode) => `export const ${mode} = ${JSON.stringify(values)};\n`)
      .join(""),
  );
  return root;
}

test("all environment modes retain only explicit public configuration", (t) => {
  const root = fixture(t);
  assert.deepEqual(prepareCloudflareArtifact(root), {
    modes: 3,
    checkedCredentialValues: 3,
  });
  const source = readFileSync(join(root, "cloudflare/next-env.mjs"), "utf8");
  assert.match(source, /pk.isolated-public-fixture/);
  assert.match(source, /https:\/\/api.example.test/);
  assert.doesNotMatch(
    source,
    /password|geoapify|auth-fixture|GOOGLE_AUTH|identity.example/,
  );
  assert.equal(existsSync(join(root, "worker.js")), true);
});

test("a credential elsewhere in the bundle blocks deployment without logging its value", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "assets"));
  writeFileSync(
    join(root, "assets/accidental.js"),
    "isolated-geoapify-fixture",
  );
  assert.throws(
    () => prepareCloudflareArtifact(root),
    (error) => {
      assert.match(error.message, /assets\/accidental.js/);
      assert.doesNotMatch(error.message, /isolated-geoapify-fixture/);
      return true;
    },
  );
  assert.equal(existsSync(join(root, "worker.js")), false);
});

test("an unrecognised upstream format fails closed", (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, "cloudflare/next-env.mjs"),
    "export const production = {};",
  );
  assert.throws(() => prepareCloudflareArtifact(root), /Incomplete/);
  assert.equal(existsSync(join(root, "worker.js")), false);
});

test("internal package links are scanned once and external links fail closed", (t) => {
  const root = fixture(t);
  symlinkSync(join(root, "cloudflare"), join(root, "package-link"));
  assert.equal(prepareCloudflareArtifact(root).modes, 3);
  const other = fixture(t);
  symlinkSync(other, join(root, "outside-link"));
  assert.throws(
    () => prepareCloudflareArtifact(root),
    /outside the verified artifact/,
  );
  assert.equal(existsSync(join(root, "worker.js")), false);
});
