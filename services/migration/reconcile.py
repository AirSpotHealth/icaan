"""Rehearse WP2 against an isolated, approved icaan_test copy. Always roll back."""

import argparse
import json
import os
from collections import Counter
from pathlib import Path
from uuid import UUID, uuid5, NAMESPACE_URL

from prepare import prepare, read_document, identifier, number, text


def markers(db, rows, choices):
    """Only resolve public markers. Explicit decisions must refer to current candidates."""
    seen = set()
    for row in rows:
        key = identifier(row["id"])
        if key in seen:
            raise ValueError("Repeated marker ID")
        seen.add(key)
        if (
            row["is_public"] is not True
            or row["geocoded_context"].get("source") != "covid_action_map"
        ):
            raise ValueError("Expected public COVID Action Map markers")
        name = text(row["name"], 120, True)
        address = row.get("address_line1") or ""
        lat = number(row["latitude"], -85.051128, 85.051128)
        lng = number(row["longitude"], -180, 180)
        existing = db.execute(
            """SELECT v.id,v.status FROM app.place_links l JOIN app.venues v ON v.id=l.venue_id
        WHERE source='covid_action_map' AND source_id=%s""",
            (key,),
        ).fetchone()
        if existing:
            yield key, "linked" if existing[1] == "public" else "review", []
            continue
        options = db.execute(
            "SELECT id,confident FROM app.place_candidates(%s,%s,%s,%s,NULL)",
            (name, address, lat, lng),
        ).fetchall()
        ids = [str(o[0]) for o in options]
        choice = choices.get(key)
        if not choice and len(ids) == 1 and options[0][1]:
            choice = ids[0]
        if choice == "new" or (not choice and not options):
            target = db.execute(
                """INSERT INTO app.venues(id,org_id,name,address,location,status,listed_without_readings)
              SELECT %s,org_id,%s,%s,ST_SetSRID(ST_MakePoint(%s,%s),4326),'public',true FROM app.community_config RETURNING id""",
                (uuid5(NAMESPACE_URL, "icaan:covid_action_map:" + key), name, address, lng, lat),
            ).fetchone()[0]
            outcome = "created"
        elif choice in ids:
            target = UUID(choice)
            outcome = "matched"
        else:
            yield key, "review", ids
            continue
        db.execute(
            "INSERT INTO app.place_links VALUES('covid_action_map',%s,%s)",
            (key, target),
        )
        yield key, outcome, []


def previews(db, decisions):
    """Require an original record ID, compatible venue evidence and identical readings."""
    rows = db.execute("""
    WITH previews AS (
      SELECT a.*,v.provider_id,v.location,v.name,v.address,v.place_type,
       substring(v.provider_id from '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')::uuid ref
      FROM app.measurements a JOIN app.venues v ON v.id=a.venue_id
      WHERE a.source='airspot_preview' AND a.published AND v.status='public'
       AND NOT EXISTS(SELECT FROM app.duplicate_decisions d WHERE d.preview_event=a.event_id)
    )
    SELECT p.event_id,p.venue_id,b.event_id,b.venue_id,
      p.observed_at=b.observed_at AND
      ROW(p.co2,p.temperature,p.humidity,p.pm25,p.extra_metrics) IS NOT DISTINCT FROM
      ROW(b.co2,b.temperature,b.humidity,b.pm25,b.extra_metrics) AS same_reading,
      v.status='public' AND ST_DWithin(p.location::geography,v.location::geography,25)
      AND app.place_text(p.name)<>'' AND app.place_text(p.name)=app.place_text(v.name)
      AND (p.address='' OR v.address='' OR app.place_text(p.address)=app.place_text(v.address))
      AND (p.place_type IS NULL OR v.place_type IS NULL OR p.place_type=v.place_type) AS same_place,
      count(*) OVER(PARTITION BY p.event_id)
    FROM previews p LEFT JOIN app.measurements b ON b.event_id=p.ref AND b.published
      AND b.source IN ('json_import','csv_import','device','web_manual','CO2 Trackers','airspot_map_import')
    LEFT JOIN app.venues v ON v.id=b.venue_id AND v.org_id=b.org_id
    """).fetchall()
    seen = set()
    for event, venue, original, target, same, match, n in rows:
        if event in seen:
            continue
        seen.add(event)
        decision = decisions.get(str(event))
        if decision == "independent":
            db.execute(
                "INSERT INTO app.duplicate_decisions(preview_event,outcome,reason) VALUES(%s,'independent','reviewed')",
                (event,),
            )
            yield str(event), "independent", []
            continue
        if (
            n != 1
            or not same
            or target == venue
            or (decision != str(original) if decision is not None else not match)
            or not original
        ):
            yield str(event), "review", [str(original)] if original else []
            continue
        # Only retire standalone preview venues. Preserve originals and leave shared
        # venues, later contributions and sensor assignments for a reviewer.
        safe = db.execute(
            """SELECT (SELECT count(*) FROM app.measurements WHERE venue_id=%s)=1
          AND NOT EXISTS(SELECT FROM app.assignments WHERE venue_id=%s)
          AND NOT EXISTS(SELECT FROM app.place_links WHERE venue_id=%s)
          AND NOT EXISTS(SELECT FROM app.submissions WHERE existing_venue=%s OR published_venue=%s)
          AND EXISTS(SELECT FROM app.venues WHERE id=%s AND status='public')
          AND EXISTS(SELECT FROM app.latest WHERE venue_id=%s AND event_id=%s)""",
            (venue, venue, venue, venue, venue, target, venue, event),
        ).fetchone()[0]
        if not safe:
            yield str(event), "review", []
            continue
        db.execute(
            """INSERT INTO app.duplicate_decisions(preview_event,canonical_event,outcome,reason)
          VALUES(%s,%s,'duplicate',%s)""",
            (event, original, "reviewed" if decision else "verified_source"),
        )
        db.execute("UPDATE app.venues SET status='private' WHERE id=%s", (venue,))
        yield str(event), "duplicate", []


def readings(db, prepared):
    """Compare mapped records. Stage only new observations, without publication."""
    for row in prepared["records"]:
        key = row["sourceId"]
        m = row["measurements"]
        values = tuple(m.get(k) for k in ("co2", "temperature", "humidity", "pm25"))
        result = db.execute(
            """SELECT org_id=%s AND venue_id=%s AND observed_at=%s AND
          ROW(co2,temperature,humidity,pm25) IS NOT DISTINCT FROM ROW(%s::float8,%s::float8,%s::float8,%s::float8)
          FROM app.measurements WHERE event_id=%s""",
            (row["orgId"], row["venueId"], row["observedAt"], *values, key),
        ).fetchall()
        if result:
            yield key, "present" if result == [(True,)] else "review", []
            continue
        inserted = db.execute(
            """INSERT INTO app.measurements
          (org_id,venue_id,device_id,event_id,observed_at,received_at,co2,temperature,humidity,pm25,source,quality_flags,published)
          SELECT org_id,id,%s,%s,%s,%s,%s,%s,%s,%s,'airspot_map_import',ARRAY['legacy_import'],false
          FROM app.venues WHERE org_id=%s AND id=%s AND status='public'
          AND NOT EXISTS(SELECT FROM app.archive_manifests WHERE %s::timestamptz>=range_start AND %s::timestamptz<range_end)""",
            (
                row["deviceId"],
                key,
                row["observedAt"],
                row["sourceReceivedAt"],
                *values,
                row["orgId"],
                row["venueId"],
                row["observedAt"],
                row["observedAt"],
            ),
        ).rowcount
        yield key, "staged" if inserted else "review", []


def main():
    import psycopg

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("review", type=Path)
    args = parser.parse_args()
    batch = read_document(args.input)
    text(batch.get("permissionReference"), 500, True)
    prepared = (
        prepare(batch["snapshot"], batch["mapping"]) if "snapshot" in batch else None
    )
    report = {}
    with psycopg.connect(os.environ["ADMIN_TEST_URL"], autocommit=True) as db:
        if db.info.dbname != "icaan_test" or db.info.host not in (
            "localhost",
            "127.0.0.1",
            "::1",
        ):
            raise ValueError("Use a local isolated icaan_test database")
        with db.transaction(force_rollback=True):
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            db.execute("SET LOCAL statement_timeout='30s'")
            for name, records in [
                ("previews", previews(db, batch.get("previewChoices", {}))),
                (
                    "markers",
                    markers(
                        db, batch.get("markers", []), batch.get("markerChoices", {})
                    ),
                ),
                ("readings", readings(db, prepared) if prepared else []),
            ]:
                counts = Counter()
                review = []
                for key, outcome, candidates in records:
                    counts[outcome] += 1
                    if outcome == "review":
                        review.append({"id": key, "candidates": candidates})
                report[name] = review
                print(name, dict(counts))
            if prepared:
                report["quarantine"] = prepared["quarantine"]
                print("snapshot", prepared["manifest"]["counts"])
    with os.fdopen(
        os.open(args.review, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w"
    ) as out:
        json.dump(report, out, indent=2)


if __name__ == "__main__":
    main()
