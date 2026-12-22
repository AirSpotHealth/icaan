import tempfile, unittest
from pathlib import Path
from archive import verify_remote


class CorruptStorage:
    def download_file(self, bucket, key, path):
        Path(path).write_bytes(b"corrupt")


class ArchiveTests(unittest.TestCase):
    def test_monthly_deadline(self):
        from archive import monthly_current
        from datetime import datetime

        last = datetime(2026, 12, 1, 4, 31)
        self.assertTrue(monthly_current(datetime(2027, 1, 1, 6, 29), last))
        self.assertFalse(monthly_current(datetime(2027, 1, 1, 6, 30), last))
        self.assertTrue(
            monthly_current(datetime(2028, 3, 1, 5), datetime(2028, 2, 1, 5))
        )
        self.assertFalse(monthly_current(last, None))
        self.assertFalse(
            monthly_current(datetime(2026, 12, 1, 7), datetime(2026, 12, 1, 4, 29))
        )
        self.assertTrue(monthly_current(last, last))

    def test_sydney_role_client(self):
        from archive import storage_client
        from unittest.mock import patch

        with (
            patch.dict(
                "os.environ",
                {"ARCHIVE_DATABASE_URL": "test", "ARCHIVE_S3_BUCKET": "test"},
                clear=True,
            ),
            patch("archive.boto3.client") as client,
        ):
            storage_client()
            client.assert_called_once_with("s3", region_name="ap-southeast-2")

    def test_corrupt_readback_fails_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                verify_remote(CorruptStorage(), "test", "test", "expected", 100, folder)


if __name__ == "__main__":
    unittest.main()


# Uses PostgreSQL/Parquet for real; only remote object transport is replaced.
class MemoryStorage:
    def __init__(self):
        self.objects = {}
        self.corrupt = False
        self.bad_manifest = False
        self.versioned = False
        self.ignore_delete = False

    def get_bucket_versioning(self, Bucket):
        return {"Status": "Enabled"} if self.versioned else {}

    def head_object(self, Bucket, Key):
        from botocore.exceptions import ClientError

        if Key not in self.objects:
            raise ClientError({"Error": {"Code": "404"}}, "HeadObject")
        return {}

    def upload_file(self, path, bucket, key, ExtraArgs=None):
        self.objects[key] = Path(path).read_bytes()

    def download_file(self, bucket, key, path):
        Path(path).write_bytes(b"corrupt" if self.corrupt else self.objects[key])

    def delete_object(self, Bucket, Key):
        if not self.ignore_delete:
            self.objects.pop(Key, None)

    def put_object(self, **kwargs):
        self.objects[kwargs["Key"]] = b"{}" if self.bad_manifest else kwargs["Body"]


class ArchiveRoundTrip(unittest.TestCase):
    def test_verified_archive_preserves_summary_and_restores_rows(self):
        import os, uuid, json, io
        from unittest.mock import patch
        from datetime import datetime, timedelta, timezone
        import psycopg
        import pyarrow.parquet as pq
        from archive import run

        dsn = os.getenv("ARCHIVE_TEST_URL")
        if not dsn:
            self.skipTest(
                "ARCHIVE_TEST_URL required for isolated PostgreSQL round trip"
            )
        with psycopg.connect(dsn, autocommit=True) as db:
            self.assertEqual(db.info.dbname, "icaan_test", "refusing non-test database")
            org, venue, device, event = [uuid.uuid4() for _ in range(4)]
            when = datetime.now(timezone.utc).replace(
                hour=12, minute=0, second=0, microsecond=0
            ) - timedelta(days=370)
            while (
                db.execute(
                    "SELECT FROM app.archive_manifests WHERE range_start<=%s AND range_end>%s",
                    (when, when),
                ).fetchone()
                is not None
            ):
                when -= timedelta(days=1)
            db.execute(
                "INSERT INTO app.organizations VALUES(%s,'SYNTHETIC archive test')",
                (org,),
            )
            db.execute(
                "INSERT INTO app.venues(id,org_id,name,location,status) VALUES(%s,%s,'SYNTHETIC archive',ST_SetSRID(ST_MakePoint(0,0),4326),'public')",
                (venue, org),
            )
            db.execute(
                "INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,temperature,humidity,pm25,source,published) VALUES(%s,%s,%s,%s,%s,812,-5,0,3.5,'synthetic-archive-test',true)",
                (org, device, event, venue, when),
            )
            with psycopg.connect(dsn) as locker:
                locker.execute(
                    "SELECT pg_advisory_xact_lock(52811492,%s)",
                    (int(when.timestamp() // 86400),),
                )
                with self.assertRaises(psycopg.errors.SerializationFailure):
                    db.execute(
                        "INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,source,published) VALUES(%s,%s,%s,%s,%s,812,'synthetic-race',true)",
                        (org, device, uuid.uuid4(), venue, when),
                    )
            storage = MemoryStorage()
            storage.corrupt = True
            env = {
                "ARCHIVE_DATABASE_URL": dsn,
                "ARCHIVE_S3_BUCKET": "test",
            }
            with (
                patch.dict(os.environ, env),
                patch("archive.boto3.client", return_value=storage),
            ):
                with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                    run()
                self.assertEqual(
                    db.execute(
                        "SELECT count(*) FROM app.measurements WHERE event_id=%s",
                        (event,),
                    ).fetchone()[0],
                    1,
                )
                storage.corrupt = False
                storage.bad_manifest = True
                with self.assertRaisesRegex(ValueError, "Remote manifest mismatch"):
                    run()
                storage.bad_manifest = False
                run()
            self.assertEqual(
                db.execute(
                    "SELECT count(*) FROM app.measurements WHERE event_id=%s", (event,)
                ).fetchone()[0],
                0,
            )
            self.assertEqual(
                db.execute(
                    "SELECT samples,co2_sum FROM app.hourly WHERE venue_id=%s", (venue,)
                ).fetchone(),
                (1, 812),
            )
            # Public charts must still read the archived summary with a leftover dirty marker.
            with db.transaction():
                db.execute("SET LOCAL ROLE icaan_api")
                chart = db.execute(
                    "SELECT * FROM app.public_history(%s,%s,%s)",
                    (venue, when + timedelta(minutes=5), when + timedelta(minutes=55)),
                ).fetchall()
                self.assertEqual(chart, [(when, 812, 1)])
                metrics = db.execute(
                    "SELECT * FROM app.public_history_metrics(%s,%s,%s)",
                    (venue, when + timedelta(minutes=5), when + timedelta(minutes=55)),
                ).fetchall()
                self.assertEqual(metrics, [(when, 812, 1, -5, 1, 0, 1, 3.5, 1)])
            manifest = json.loads(
                next(
                    v
                    for k, v in storage.objects.items()
                    if k.endswith(".manifest.json")
                )
            )
            rows = pq.read_table(
                io.BytesIO(storage.objects[manifest["key"]])
            ).to_pylist()
            row = next(x for x in rows if x["event_id"] == str(event))
            self.assertEqual(row["co2"], 812)
            self.assertEqual(row["observed_at"], when)
            self.assertEqual(
                (row["temperature"], row["humidity"], row["pm25"]), (-5, 0, 3.5)
            )
            # Restore into a staging table; never merge blindly into live measurements.
            db.execute(
                "CREATE TEMP TABLE restored(event_id uuid,observed_at timestamptz,co2 float8)"
            )
            db.execute(
                "INSERT INTO restored VALUES(%s,%s,%s)",
                (row["event_id"], row["observed_at"], row["co2"]),
            )
            self.assertEqual(
                db.execute("SELECT event_id,co2 FROM restored").fetchone(), (event, 812)
            )

            from archive import expire
            from restore_check import prepare, stage

            chunk = manifest["chunk"].split(".")[-1]
            with db.transaction(force_rollback=True):
                prepare(db)
                self.assertEqual(stage(db, storage, "test", chunk), manifest["rows"])
                self.assertEqual(
                    db.execute(
                        "SELECT co2 FROM pg_temp.archive_stage WHERE event_id=%s",
                        (event,),
                    ).fetchone(),
                    (812,),
                )

            self.assertEqual(expire(db, storage, "test"), 0)
            with db.transaction(force_rollback=True):
                db.execute(
                    "INSERT INTO app.duplicate_decisions(preview_event,canonical_event,outcome,reason) VALUES(%s,%s,'duplicate','verified_source')",
                    (uuid.uuid4(), event),
                )
                db.execute(
                    "UPDATE app.archive_manifests SET archived_at=now()-interval '5 years',verified_at=now() WHERE object_key=%s",
                    (manifest["key"],),
                )
                self.assertEqual(expire(db, storage, "test"), 1)
                self.assertIn(manifest["key"], storage.objects)
                db.execute(
                    """INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision)
                    VALUES(%s,%s,%s,%s,%s,812,1)""",
                    (venue, org, device, event, when),
                )
                db.execute(
                    """INSERT INTO app.reading_reports(venue_id,revision,observed_at,reason,co2)
                    VALUES(%s,1,%s,'value',812)""",
                    (venue, when),
                )
                db.execute(
                    """INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,
                    observed_at,instrument,status,published_venue) VALUES(%s,%s,'Synthetic','',1,2,812,%s,'','published',%s)""",
                    (event, uuid.uuid4(), when, venue),
                )
                storage.versioned = True
                with self.assertRaisesRegex(ValueError, "unversioned"):
                    expire(db, storage, "test", True)
                storage.versioned = False
                storage.ignore_delete = True
                with self.assertRaisesRegex(ValueError, "not confirmed"):
                    expire(db, storage, "test", True)
                self.assertEqual(
                    db.execute(
                        "SELECT co2 FROM app.latest WHERE venue_id=%s", (venue,)
                    ).fetchone(),
                    (812,),
                )
                storage.ignore_delete = False
                self.assertEqual(expire(db, storage, "test", True), 1)
                self.assertEqual(
                    db.execute(
                        "SELECT co2 FROM app.public_venue(%s)", (venue,)
                    ).fetchone(),
                    (None,),
                )
                self.assertEqual(
                    db.execute(
                        "SELECT co2 FROM app.reading_reports WHERE venue_id=%s",
                        (venue,),
                    ).fetchone(),
                    (None,),
                )
                self.assertEqual(
                    db.execute(
                        "SELECT co2,metrics_expired_at IS NOT NULL FROM app.submissions WHERE id=%s",
                        (event,),
                    ).fetchone(),
                    (None, True),
                )
                self.assertNotIn(manifest["key"] + ".manifest.json", storage.objects)
                self.assertNotIn(manifest["key"], storage.objects)
                with self.assertRaisesRegex(ValueError, "Missing or expired"):
                    stage(db, storage, "test", chunk)
                with db.transaction(force_rollback=True):
                    db.execute("SET LOCAL ROLE icaan_api")
                    self.assertEqual(
                        db.execute(
                            "SELECT app.public_summary_hour(%s)", (venue,)
                        ).fetchone(),
                        (when,),
                    )
                    self.assertEqual(
                        db.execute(
                            "SELECT co2,count FROM app.public_history_metrics(%s,%s,%s)",
                            (venue, when, when + timedelta(hours=1)),
                        ).fetchone(),
                        (812, 1),
                    )

                self.assertEqual(
                    db.execute(
                        "SELECT outcome FROM app.duplicate_decisions WHERE canonical_event=%s",
                        (event,),
                    ).fetchone(),
                    ("duplicate",),
                )
                with (
                    self.assertRaises(psycopg.errors.InvalidParameterValue),
                    db.transaction(),
                ):
                    db.execute(
                        "INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,source,published) VALUES(%s,%s,%s,%s,%s,812,'synthetic-restore',true)",
                        (org, device, event, venue, when),
                    )
                self.assertEqual(expire(db, storage, "test", True), 0)
                self.assertEqual(
                    db.execute(
                        "SELECT samples FROM app.hourly WHERE venue_id=%s", (venue,)
                    ).fetchone(),
                    (1,),
                )
