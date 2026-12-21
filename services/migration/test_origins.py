import os
import unittest
from uuid import uuid4
from origins import backfill, source_code


class AttributionTests(unittest.TestCase):
    def test_org_and_format_required(self):
        row = dict(
            org_id=str(uuid4()),
            organizations={"name": "Clean Air Map"},
            source="csv_import",
            status="approved",
        )
        self.assertEqual(
            source_code(row, {"Clean Air Map": row["org_id"]}), "raven-csv"
        )
        with self.assertRaises(ValueError):
            source_code(row, {"Clean Air Map": str(uuid4())})
        row["organizations"]["name"] = "Airspot Health"
        self.assertEqual(
            source_code(row, {"Airspot Health": row["org_id"]}), "airspot-csv"
        )

    @unittest.skipUnless(os.getenv("ADMIN_TEST_URL"), "isolated database required")
    def test_preview_credit_replay(self):
        import psycopg

        db = psycopg.connect(os.environ["ADMIN_TEST_URL"])
        self.addCleanup(db.close)
        self.assertEqual(db.info.dbname, "icaan_test")
        self.assertIn(db.info.host, ("localhost", "127.0.0.1"))
        q = db.execute
        org, origin, key, preview = uuid4(), str(uuid4()), uuid4(), uuid4()
        orgs = {"Clean Air Map": origin}
        q("INSERT INTO app.organizations(id,name) VALUES(%s,'Synthetic')", (org,))
        for event, method in [(key, "csv_import"), (preview, "airspot_preview")]:
            venue = q(
                """INSERT INTO app.venues(org_id,name,location,status,provider_id) VALUES(%s,'Fixture',ST_SetSRID(ST_MakePoint(11,21),4326),'public',%s) RETURNING id""",
                (org, str(key)),
            ).fetchone()[0]
            q(
                """INSERT INTO app.measurements(org_id,venue_id,device_id,event_id,observed_at,co2,source,published) VALUES(%s,%s,gen_random_uuid(),%s,now(),675,%s,true)""",
                (org, venue, event, method),
            )
        row = dict(
            org_id=origin,
            id=str(key),
            source="csv_import",
            organizations=dict(name="Clean Air Map"),
            status="approved",
            timestamp=q("select now()").fetchone()[0].isoformat(),
            measurement_values=[
                dict(measurement_id=str(key), type="co2", unit="ppm", value=675)
            ],
        )
        for _ in range(2):
            self.assertEqual(backfill(db, org, [row], orgs, "isolated"), 2)
        self.assertEqual(
            q(
                "SELECT count(*),count(distinct source_record) FROM app.reading_origins WHERE org_id=%s AND code='raven-csv'",
                (org,),
            ).fetchone(),
            (2, 1),
        )
        row["measurement_values"][0]["value"] = 0
        with self.assertRaises(ValueError):
            backfill(db, org, [row], orgs, "isolated")
