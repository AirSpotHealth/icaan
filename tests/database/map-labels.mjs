// Decode actual PostGIS MVT output using an independent, pinned decoder.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { readingLabelCandidates } from "../../apps/web/lib/map-reading-labels.ts";
const fixture = JSON.parse(
  execFileSync(
    process.env.ICAAN_TEST_PYTHON || "python3",
    ["tests/database/map-label-fixture.py"],
    { maxBuffer: 30 * 1024 * 1024, timeout: 120000 },
  ),
);
const decode = (name) => {
  const layer = new VectorTile(
    new PbfReader(Buffer.from(fixture.tiles[name], "base64")),
  ).layers.venues;
  return layer
    ? Array.from(
        { length: layer.length },
        (_, i) => layer.feature(i).properties,
      )
    : [];
};
const street = decode("street");
const published = fixture.points.filter((p) => p.status === "public");
const ids = (points) => new Set(points.map((p) => p.id));
assert.equal(street.length, 10000, "culling must never remove public points");
assert.deepEqual(
  ids(street),
  ids(published),
  "private/pending must stay excluded",
);
assert(street.every((p) => p.count === 1));
assert(
  street.every(
    (p) =>
      Object.keys(p).sort().join(",") ===
      "co2,count,id,label_candidate,name,observed_epoch",
  ),
  "public tile contains only allowlisted properties",
);
const candidates = street.filter((p) => p.label_candidate);
assert.equal(candidates.length, 64, "one candidate per interior 64px cell");
assert.deepEqual(
  ids(candidates),
  readingLabelCandidates(published, fixture.z),
  "SQL and live overlay must use the same stable grid",
);
assert.deepEqual(
  ids(decode("same").filter((p) => p.label_candidate)),
  ids(candidates),
);
for (const [name, co2] of [
  ["filtered", 25000],
  ["dated", 25001],
]) {
  const data = decode(name),
    expected = published.filter((p) => p.co2 === co2);
  assert.deepEqual(
    ids(data),
    ids(expected),
    name + " filters apply before choosing labels",
  );
  assert.deepEqual(
    ids(data.filter((p) => p.label_candidate)),
    readingLabelCandidates(expected, fixture.z),
  );
}
const broad = decode("broad");
assert.equal(
  broad.reduce((sum, p) => sum + p.count, 0),
  10000,
  "broad aggregates preserve exact counts",
);
assert(
  broad.every((p) => p.label_candidate === false),
  "broad zoom does not place measurement labels",
);
assert(
  street.every(
    (p) => p.observed_epoch === (p.co2 === 25000 ? 1577836800 : 1577923200),
  ),
);
assert(broad.every((p) => p.count === 1 || p.observed_epoch === undefined));
assert.equal(decode("empty").length, 0);
for (const [metric, value] of [
  ["temperature", -3.5],
  ["humidity", 0],
  ["pm25", 10.25],
]) {
  const data = decode(metric);
  const expected = published.filter(
    (p) => metric !== "temperature" || p.co2 === 25001,
  );
  assert.deepEqual(
    ids(data),
    ids(expected),
    `${metric} excludes missing/private/pending`,
  );
  assert(data.every((p) => p.value === value && p.metric === metric));
  assert(
    data.every(
      (p) =>
        Object.keys(p).sort().join(",") ===
        "co2,count,id,label_candidate,metric,name,observed_epoch,value",
    ),
  );
  assert.deepEqual(
    ids(data.filter((p) => p.label_candidate)),
    readingLabelCandidates(expected, fixture.z),
  );
  assert.equal(
    decode(metric + "_broad").reduce((sum, p) => sum + p.count, 0),
    expected.length,
  );
  assert.equal(decode(metric + "_empty").length, 0);
}
assert.equal(decode("temperature_missing").length, 0);
const humid = decode("only_humidity");
assert.equal(humid.length, 1);
assert.equal(humid[0].id, published[0].id);
assert.equal(humid[0].value, 0);
assert.equal(humid[0].co2, undefined);
assert.deepEqual(
  decode("unfiltered_humidity").find((p) => p.id === humid[0].id),
  humid[0],
);
assert.equal(decode("other_category").length, 0);
assert.equal(decode("requires_co2").length, 0);
const { tiles, points, ...report } = fixture;
report.fileSHA256 = Object.fromEntries(
  [
    "apps/web/lib/map-reading-labels.ts",
    "db/migrations/017_map_label_candidates.sql",
    "db/migrations/018_map_measurements.sql",
    "db/migrations/020_tile_observation_time.sql",
    "db/migrations/021_orgs_handoff_and_flexible_metrics.sql",
    "db/migrations/024_place_categories.sql",
  ].map((path) => [
    path,
    createHash("sha256").update(readFileSync(path)).digest("hex"),
  ]),
);
report.verification = {
  publicPoints: street.length,
  candidates: candidates.length,
  privateAndPendingExcluded: true,
  filterAndDateSelection: true,
  stableGridMatchesLive: true,
  aggregateCountsPreserved: true,
  rolledBack: true,
  categoryAndMissingCO2: true,
  selectedMetricValuesCountsAndIsolation: true,
};
mkdirSync("artifacts", { recursive: true });
writeFileSync(
  "artifacts/map-label-database.json",
  JSON.stringify(report, null, 2) + "\n",
);
console.log(
  JSON.stringify(
    {
      ...report,
      querySamplesMs: undefined,
      runs: report.runs.map(({ samplesMs, ...run }) => run),
    },
    null,
    2,
  ),
);

for (const [query, samples] of Object.entries(report.querySamplesMs)) {
  const maximum = Math.max(...samples);
  console.log(
    `${query}: ${samples.length} queries, maximum ${maximum.toFixed(1)} ms`,
  );
  assert(maximum <= 200, `${query} exceeded 200 ms: ${maximum.toFixed(1)} ms`);
}
