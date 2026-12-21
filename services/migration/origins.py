"""Join approved AirSpot records to a private local iCAAN projection by UUID."""

from datetime import datetime
from prepare import identifier

# Never infer dataset ownership from the transport format alone.
SOURCES = {
    ("IndoorCO2Map", "json_import"): ("indoor-json", "IndoorCO2Map", "JSON import"),
    ("Covid CO2 Tracker", "CO2 Trackers"): (
        "trackers-api",
        "CO₂ Trackers",
        "API import",
    ),
    ("Clean Air Map", "csv_import"): ("raven-csv", "Raven Clean Air Map", "CSV import"),
    ("Airspot Health", "csv_import"): ("airspot-csv", "AirSpot", "CSV import"),
    ("Airspot Health", "web_manual"): ("airspot-manual", "AirSpot", "Manual entry"),
    ("Airspot Health", "device"): ("airspot-device", "AirSpot", "Device"),
}


def source_code(row, approved):
    org = row["organizations"]["name"]
    if identifier(row["org_id"]) != approved[org] or row["status"] not in (
        "public",
        "approved",
    ):
        raise ValueError("Unapproved origin")
    return SOURCES[org, row["source"]][0]


def backfill(db, org, rows, approved, permission):
    """Run in the caller's transaction on a local copy only. Fail closed on mismatch."""
    if db.info.host not in ("127.0.0.1", "localhost", "::1") or db.info.dbname not in (
        "icaan_attribution",
        "icaan_rehearsal",
        "icaan_test",
    ):
        raise ValueError("Local database required")
    if db.autocommit and db.info.transaction_status == 0:
        raise ValueError("Provide an explicit transaction")
    by_id = {identifier(row["id"]): row for row in rows}
    if len(by_id) != len(rows):
        raise ValueError("Ambiguous source records")
    for code, name, method in SOURCES.values():
        db.execute(
            """INSERT INTO app.contribution_sources(org_id,code,original_source,contributor,method,permission_reference)
        VALUES (%s,%s,%s,'AirSpot',%s,%s) ON CONFLICT DO NOTHING""",
            (org, code, name, method, permission),
        )
        stored = db.execute(
            "SELECT original_source,contributor,method FROM app.contribution_sources WHERE org_id=%s AND code=%s",
            (org, code),
        ).fetchone()
        if stored != (name, "AirSpot", method):
            raise ValueError("Conflicting registry entry")
    db.execute(
        """CREATE TEMP TABLE origin_stage (LIKE app.reading_origins INCLUDING INDEXES) ON COMMIT DROP"""
    )
    records = db.execute(
        """SELECT m.event_id,m.device_id,m.venue_id,m.source,m.observed_at,m.co2,v.provider_id
        FROM app.measurements m JOIN app.venues v ON v.id=m.venue_id
        WHERE m.org_id=%s AND m.published AND v.status='public'
        AND NOT EXISTS (SELECT FROM app.contribution_receipts c WHERE c.org_id=m.org_id
            AND c.event_id=m.event_id AND c.outcome='published')""",
        (org,),
    ).fetchall()
    with db.cursor().copy("COPY origin_stage FROM STDIN") as stream:
        for event, device, venue, kind, stamp, ppm, ref in records:
            key = identifier(ref) if kind == "airspot_preview" else str(event)
            row = by_id[key]
            (metric,) = row["measurement_values"]
            if (
                kind not in (row["source"], "airspot_preview")
                or stamp != datetime.fromisoformat(row["timestamp"])
                or metric["measurement_id"] != key
                or metric["type"] != "co2"
                or metric["unit"] != "ppm"
                or float(metric["value"]) != ppm
            ):
                raise ValueError("Conflicting source evidence")
            stream.write_row(
                (event, device, venue, org, source_code(row, approved), key)
            )
    db.execute(
        "INSERT INTO app.reading_origins SELECT * FROM origin_stage ON CONFLICT DO NOTHING"
    )
    if db.execute(
        "SELECT * FROM origin_stage EXCEPT SELECT * FROM app.reading_origins LIMIT 1"
    ).fetchone():
        raise ValueError("Existing credit differs")
    db.execute("DROP TABLE pg_temp.origin_stage")
    return len(records)
