"""Archive sealed chunks. A successful remote read-back is required before deletion."""

import argparse
import re
import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone, timedelta
from pathlib import Path
import boto3
from botocore.exceptions import ClientError
import psycopg
from psycopg import sql
import pyarrow as pa
import pyarrow.parquet as pq

COLUMNS = [
    "org_id",
    "device_id",
    "event_id",
    "venue_id",
    "observed_at",
    "received_at",
    "co2",
    "temperature",
    "humidity",
    "pm25",
    "source",
    "schema_version",
    "quality_flags",
    "published",
    "extra_metrics",
    "device_verified",
]
SCHEMA = pa.schema(
    [(n, pa.string()) for n in COLUMNS[:4]]
    + [(n, pa.timestamp("us", tz="UTC")) for n in COLUMNS[4:6]]
    + [(n, pa.float64()) for n in COLUMNS[6:10]]
    + [
        ("source", pa.string()),
        ("schema_version", pa.int32()),
        ("quality_flags", pa.list_(pa.string())),
        ("published", pa.bool_()),
        ("extra_metrics", pa.string()),
        ("device_verified", pa.bool_()),
    ]
)


def file_hash(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while block := f.read(1024 * 1024):
            h.update(block)
    return h.hexdigest()


def verify_remote(s3, bucket, key, expected_hash, expected_count, directory):
    path = Path(directory) / "readback.parquet"
    s3.download_file(bucket, key, str(path))
    if file_hash(path) != expected_hash:
        raise ValueError("Remote archive checksum mismatch; raw chunk retained")
    if pq.ParquetFile(path).metadata.num_rows != expected_count:
        raise ValueError("Remote archive count mismatch; raw chunk retained")


def expire(db, s3, bucket, apply=False):
    # Keep the sealed time range in PostgreSQL. It protects summaries from refreshes.
    rows = db.execute("""SELECT chunk_name,object_key FROM app.archive_manifests
 WHERE expired_at IS NULL AND archived_at+interval '5 years'<=now()
 ORDER BY archived_at""").fetchall()
    if apply and rows:
        # Versioned storage would preserve hidden raw copies after DeleteObject.
        if s3.get_bucket_versioning(Bucket=bucket).get("Status"):
            raise ValueError("Expiry requires a dedicated unversioned bucket")
        for chunk, key in rows:
            with db.transaction():
                digest, start = db.execute(
                    """SELECT sha256,range_start FROM app.archive_manifests
                    WHERE chunk_name=%s AND object_key=%s AND expired_at IS NULL
                    AND archived_at+interval '5 years'<=now() FOR UPDATE""",
                    (chunk, key),
                ).fetchone()
                if (
                    not re.fullmatch(r"[a-f0-9]{64}", digest)
                    or key != f"measurements/{start:%Y/%m/%d}/{chunk}-{digest}.parquet"
                ):
                    raise ValueError("Unexpected archive key")
                # All database checks precede external deletes. Commit only
                # after both keys are absent. Retries tolerate a partial delete.
                db.execute("SELECT app.finish_archive_expiry(%s,%s)", (chunk, key))
                for obj in (key, key + ".manifest.json"):
                    s3.delete_object(Bucket=bucket, Key=obj)
                    try:
                        s3.head_object(Bucket=bucket, Key=obj)
                    except ClientError as exc:
                        if exc.response["Error"]["Code"] not in ("404", "NoSuchKey"):
                            raise
                    else:
                        raise ValueError("Remote archive deletion not confirmed")
    return len(rows)


def monthly_current(now, last):
    """Sydney wall times. Allow the 04:30 job two hours to finish."""
    deadline = now.replace(day=1, hour=6, minute=30, second=0, microsecond=0)
    if now < deadline:
        deadline = (deadline - timedelta(days=1)).replace(day=1)
    return last is not None and deadline - timedelta(hours=2) <= last <= now


def inspect(mode):
    with psycopg.connect(os.environ["ARCHIVE_DATABASE_URL"]) as db:
        db.execute("SET TRANSACTION READ ONLY")
        days, eligible, due = db.execute("""SELECT online_days,
          (SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_schema='app'
           AND hypertable_name='measurements' AND range_end<now()-make_interval(days=>online_days)),
          (SELECT count(*) FROM app.archive_manifests WHERE expired_at IS NULL
           AND archived_at+interval '5 years'<=now()) FROM app.storage_policy""").fetchone()
        health = db.execute("""SELECT now() AT TIME ZONE 'Australia/Sydney',
                               last_success AT TIME ZONE 'Australia/Sydney', deferred
                               FROM app.archive_health""").fetchone()
        print(
            json.dumps(
                dict(
                    onlineDays=days,
                    eligibleChunks=eligible,
                    dueForExpiry=due,
                    recent=bool(health and monthly_current(*health[:2])),
                    deferred=health[2] if health else None,
                )
            )
        )
        if mode == "check" and (
            not health
            or not monthly_current(*health[:2])
            or health[2]
            or due
            or eligible > 32
        ):
            raise SystemExit("Archive stale, deferred or overdue")


def storage_client():
    if not os.getenv("ARCHIVE_DATABASE_URL") or not os.getenv("ARCHIVE_S3_BUCKET"):
        raise SystemExit("Archive environment is incomplete")
    return boto3.client("s3", region_name="ap-southeast-2")


def run():
    s3 = storage_client()
    bucket = os.environ["ARCHIVE_S3_BUCKET"]
    with psycopg.connect(os.environ["ARCHIVE_DATABASE_URL"], autocommit=True) as db:
        if not db.execute("SELECT pg_try_advisory_lock(52811492)").fetchone()[0]:
            raise SystemExit("Another archive process owns the lock")
        db.execute("SET TIME ZONE 'UTC'")
        limit = int(os.getenv("ARCHIVE_MAX_CHUNKS", "64"))
        if not 1 <= limit <= 4096:
            raise ValueError("Invalid archive batch limit")
        apply = os.getenv("ARCHIVE_APPLY_EXPIRY", "false")
        if apply not in ("true", "false"):
            raise ValueError("Invalid expiry mode")
        due = expire(db, s3, bucket, apply == "true")
        print(json.dumps({"dueForExpiry": due}))
        archived = deferred = 0
        chunks = db.execute(
            "SELECT chunk_schema,chunk_name,range_start,range_end FROM timescaledb_information.chunks WHERE hypertable_schema='app' AND hypertable_name='measurements' AND range_end<now()-make_interval(days=>(SELECT online_days FROM app.storage_policy)) ORDER BY range_start"
        ).fetchall()
        for schema, name, start, end in chunks:
            if archived >= limit:
                break
            # Lock only the UTC day being exported. Writers to other days stay live.
            if end - start != timedelta(days=1) or start.timestamp() % 86400:
                raise ValueError("Expected one UTC day per archive chunk")
            day = int(start.timestamp() // 86400)
            db.execute("SELECT pg_advisory_lock(52811492,%s)", (day,))
            if db.execute(
                "SELECT EXISTS(SELECT FROM app.measurements WHERE observed_at>=%s AND observed_at<%s AND NOT published)",
                (start, end),
            ).fetchone()[0]:
                db.execute("SELECT pg_advisory_unlock(52811492,%s)", (day,))
                deferred += 1
                print(json.dumps({"deferred": "unpublished records", "day": day}))
                continue
            with tempfile.TemporaryDirectory(prefix="icaan-archive-") as folder:
                path = Path(folder) / "data.parquet"
                count = 0
                with db.transaction():
                    with (
                        db.cursor(name="archive_rows") as cur,
                        pq.ParquetWriter(path, SCHEMA, compression="zstd") as writer,
                    ):
                        cur.execute(
                            sql.SQL(
                                "SELECT {} FROM {}.{} ORDER BY observed_at,device_id,event_id"
                            ).format(
                                sql.SQL(",").join(map(sql.Identifier, COLUMNS)),
                                sql.Identifier(schema),
                                sql.Identifier(name),
                            )
                        )
                        while rows := cur.fetchmany(10000):
                            items = []
                            for row in rows:
                                item = dict(zip(COLUMNS, row))
                                item["extra_metrics"] = json.dumps(
                                    item["extra_metrics"], sort_keys=True
                                )
                                for key in COLUMNS[:4]:
                                    item[key] = str(item[key])
                                items.append(item)
                            writer.write_table(
                                pa.Table.from_pylist(items, schema=SCHEMA)
                            )
                            count += len(items)
                digest = file_hash(path)
                key = f"measurements/{start:%Y/%m/%d}/{name}-{digest}.parquet"
                s3.upload_file(
                    str(path),
                    bucket,
                    key,
                    ExtraArgs={
                        "ContentType": "application/vnd.apache.parquet",
                        "Metadata": {"sha256": digest, "rows": str(count)},
                    },
                )
                verify_remote(s3, bucket, key, digest, count, folder)
                manifest = {
                    "schemaVersion": 2,
                    "chunk": f"{schema}.{name}",
                    "key": key,
                    "sha256": digest,
                    "rows": count,
                    "rangeStart": start.isoformat(),
                    "rangeEnd": end.isoformat(),
                    "verifiedAt": datetime.now(timezone.utc).isoformat(),
                }
                s3.put_object(
                    Bucket=bucket,
                    Key=key + ".manifest.json",
                    Body=json.dumps(manifest).encode(),
                    ContentType="application/json",
                )
                receipt = Path(folder) / "manifest.json"
                s3.download_file(bucket, key + ".manifest.json", str(receipt))
                if json.loads(receipt.read_bytes()) != manifest:
                    raise ValueError("Remote manifest mismatch; raw chunk retained")
                # Refresh exactly the soon-to-be-dropped range before preserving aggregates.
                db.execute("SELECT app.refresh_summaries(%s,%s)", (start, end))
                with db.transaction():
                    # Never discard a chunk if the summaries disagree with the raw counts.
                    for table in ("hourly", "daily"):
                        mismatch = db.execute(
                            sql.SQL("""
                            WITH raw AS (
                              SELECT venue_id,count(co2) c,count(temperature) t,count(humidity) h,count(pm25) p
                              FROM app.measurements WHERE observed_at>=%s AND observed_at<%s AND published GROUP BY venue_id
                            ), totals AS (
                              SELECT venue_id,sum(samples) c,sum(temperature_samples) t,sum(humidity_samples) h,sum(pm25_samples) p
                              FROM app.{} WHERE time>=%s AND time<%s GROUP BY venue_id
                            ) SELECT EXISTS(SELECT FROM raw r FULL JOIN totals t USING(venue_id)
                             WHERE (r.c,r.t,r.h,r.p) IS DISTINCT FROM (t.c,t.t,t.h,t.p))
                            """).format(sql.Identifier(table)),
                            (start, end, start, end),
                        ).fetchone()[0]
                        if mismatch:
                            raise ValueError(
                                "Historical counts disagree; raw chunk retained"
                            )
                    db.execute(
                        "INSERT INTO app.archive_manifests VALUES(%s,%s,%s,%s,now(),%s,%s) ON CONFLICT(chunk_name) DO UPDATE SET verified_at=excluded.verified_at,object_key=excluded.object_key,sha256=excluded.sha256,row_count=excluded.row_count",
                        (name, key, digest, count, start, end),
                    )
                    dropped = db.execute(
                        "SELECT drop_chunks('app.measurements',older_than=>%s::timestamptz,newer_than=>%s::timestamptz)",
                        (end, start),
                    ).fetchall()
                    if len(dropped) != 1:
                        raise ValueError("Unexpected archive chunk count")
                db.execute("SELECT pg_advisory_unlock(52811492,%s)", (day,))
                archived += 1
                print(
                    json.dumps(
                        {"archived": name, "rows": count, "dropped": len(dropped)}
                    )
                )

        db.execute(
            """INSERT INTO app.archive_health VALUES(true,clock_timestamp(),%s,%s,%s)
          ON CONFLICT(singleton) DO UPDATE SET last_success=excluded.last_success,archived=excluded.archived,
          deferred=excluded.deferred,due=excluded.due""",
            (archived, deferred, due),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "mode", choices=["plan", "check", "run"], default="run", nargs="?"
    )
    mode = parser.parse_args().mode
    if mode == "run":
        run()
    else:
        inspect(mode)
