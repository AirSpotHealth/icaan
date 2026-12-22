"""Check a sealed object against the ledger in temporary staging only."""

import argparse
import json
import os
from pathlib import Path
import tempfile

import psycopg
import pyarrow.parquet as pq
from psycopg import sql

from archive import COLUMNS, SCHEMA, storage_client, verify_remote


def stage(db, s3, bucket, chunk):
    row = db.execute(
        """SELECT object_key,sha256,row_count,range_start,range_end
           FROM app.archive_manifests WHERE chunk_name=%s AND expired_at IS NULL
             AND archived_at+interval '5 years'>now()""",
        (chunk,),
    ).fetchone()
    if not row:
        raise ValueError("Missing or expired archive")
    key, digest, count, start, end = row
    if key != f"measurements/{start:%Y/%m/%d}/{chunk}-{digest}.parquet":
        raise ValueError("Archive key mismatch")
    with tempfile.TemporaryDirectory() as folder:
        receipt = Path(folder) / "manifest.json"
        s3.download_file(bucket, key + ".manifest.json", str(receipt))
        manifest = json.loads(receipt.read_bytes())
        expected = dict(
            key=key,
            sha256=digest,
            rows=count,
            rangeStart=start.isoformat(),
            rangeEnd=end.isoformat(),
            schemaVersion=2,
        )
        if any(manifest.get(k) != v for k, v in expected.items()):
            raise ValueError("Invalid archive manifest")
        verify_remote(s3, bucket, key, digest, count, folder)
        parquet = pq.ParquetFile(Path(folder) / "readback.parquet")
        if not parquet.schema_arrow.equals(SCHEMA):
            raise ValueError("Archive schema mismatch")
        with db.cursor().copy(
            sql.SQL("COPY pg_temp.archive_stage ({}) FROM STDIN").format(
                sql.SQL(",").join(map(sql.Identifier, COLUMNS))
            )
        ) as copy:
            for batch in parquet.iter_batches(batch_size=10000):
                for item in batch.to_pylist():
                    if not start <= item["observed_at"] < end:
                        raise ValueError("Unexpected archive time")
                    copy.write_row(tuple(item[k] for k in COLUMNS))
    return count


def prepare(db):
    db.execute("SET LOCAL TIME ZONE 'UTC'")
    db.execute("""CREATE TEMP TABLE archive_stage (LIKE app.measurements INCLUDING CONSTRAINTS,
                   PRIMARY KEY(device_id,observed_at,event_id)) ON COMMIT DROP""")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("chunk")
    args = parser.parse_args()
    with psycopg.connect(os.environ["ARCHIVE_DATABASE_URL"]) as db:
        with db.transaction(force_rollback=True):
            prepare(db)
            count = stage(db, storage_client(), os.environ["ARCHIVE_S3_BUCKET"], args.chunk)
            if (
                db.execute("SELECT count(*) FROM pg_temp.archive_stage").fetchone()[0]
                != count
            ):
                raise ValueError("Staging count mismatch")
            print(json.dumps({"restoredToTemporaryStaging": count}))
