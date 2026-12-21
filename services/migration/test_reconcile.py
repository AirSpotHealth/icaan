"""Integration tests use only rolled-back, isolated synthetic records."""

import os
import unittest
from uuid import uuid4
from reconcile import markers, previews, readings
from prepare import prepare
from test_prepare import fixture, ORG, VENUE


@unittest.skipUnless(os.getenv("ADMIN_TEST_URL"), "isolated PostgreSQL required")
class TestRehearsal(unittest.TestCase):
    def setUp(self):
        import psycopg

        self.db = psycopg.connect(os.environ["ADMIN_TEST_URL"])
        self.addCleanup(self.db.close)
        self.assertEqual(self.db.info.dbname, "icaan_test")
        self.assertIn(self.db.info.host, ("localhost", "127.0.0.1"))
        self.q = self.db.execute
        self.q(
            "INSERT INTO app.organizations(id,name) VALUES(%s,'Synthetic WP2')", (ORG,)
        )

    def test_retention_window(self):
        for online_days in (365, 90):
            self.q("UPDATE app.storage_policy SET online_days=%s", (online_days,))
            window = self.q("SELECT app.upload_window()").fetchone()[0]
            self.assertEqual(window.total_seconds(), (online_days - 1) * 86400)

    def test_marker_batch_preserves_totals(self):
        rows = [
            dict(id=str(uuid4()), name=f"Synthetic marker {i}", latitude=-30,
                 longitude=110 + i / 1000, is_public=True,
                 geocoded_context={"source": "covid_action_map"})
            for i in range(423)
        ]
        totals = "SELECT (SELECT count(*) FROM app.measurements), (SELECT sum(samples) FROM app.hourly), (SELECT sum(samples) FROM app.daily)"
        before = self.q(totals).fetchone()
        for expected in ("created", "linked"):
            self.assertEqual([r[1] for r in markers(self.db, rows, {})], [expected] * 423)
            self.assertEqual(self.q(totals).fetchone(), before)

    def test_confident_reuse_and_retry(self):
        marker = dict(id=str(uuid4()), name="Synthetic WP2 East", latitude=11,
                      longitude=41, address_line1="Fixture east", is_public=True,
                      geocoded_context={"source": "covid_action_map"})
        list(markers(self.db, [marker], {}))
        venue = self.q("SELECT venue_id FROM app.place_links WHERE source_id=%s",
                       (marker["id"],)).fetchone()[0]
        entry, owner = uuid4(), uuid4()
        self.q(
            """INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument)
            VALUES(%s,%s,'Synthetic WP2 EAST','Fixture east',11,41,611,now(),'Synthetic')""",
            (entry, owner),
        )
        for _ in range(2):
            result = self.q("SELECT app.auto_publish_submission(%s,%s)", (owner, entry)).fetchone()[0]
            self.assertEqual(result, {"status": "published", "venueId": str(venue)})
        self.assertEqual(self.q("SELECT count(*) FROM app.measurements WHERE venue_id=%s",
                                (venue,)).fetchone()[0], 1)

    def test_markers_and_review(self):
        row = dict(
            id=str(uuid4()),
            name="Synthetic WP2 Library",
            latitude=12,
            longitude=42,
            address_line1="Fixture road",
            is_public=True,
            geocoded_context={"source": "covid_action_map"},
        )
        self.assertEqual(list(markers(self.db, [row], {}))[0][1], "created")
        self.assertEqual(list(markers(self.db, [row], {}))[0][1], "linked")
        venue = self.q(
            "SELECT venue_id FROM app.place_links WHERE source_id=%s", (row["id"],)
        ).fetchone()[0]
        self.assertIsNone(
            self.q("SELECT observed_at FROM app.public_venue(%s)", (venue,)).fetchone()[
                0
            ]
        )
        self.q(
            "UPDATE app.venues SET name='Synthetic WP2 Library West' WHERE id=%s",
            (venue,),
        )
        self.assertEqual(
            self.q(
                "SELECT count(*) FROM app.venue_versions WHERE venue_id=%s", (venue,)
            ).fetchone()[0],
            2,
        )
        owner, entry, reviewer = uuid4(), uuid4(), uuid4()
        self.q(
            """INSERT INTO app.submissions(id,subject,name,address,latitude,longitude,co2,observed_at,instrument,created_at)
          VALUES(%s,%s,%s,%s,12,42,600,now(),'Synthetic','2000-01-01')""",
            (entry, owner, row["name"], row["address_line1"]),
        )
        self.assertEqual(
            self.q(
                "SELECT app.auto_publish_submission(%s,%s)", (owner, entry)
            ).fetchone()[0]["status"],
            "pending",
        )
        self.q("INSERT INTO app.reviewers(subject) VALUES(%s)", (reviewer,))
        self.q(
            "SELECT set_config('app.subject',%s,true),set_config('app.match_choice',%s,true)",
            (str(reviewer), str(venue)),
        )
        self.q("SET LOCAL ROLE icaan_api")
        items = self.q(
            "SELECT q FROM app.review_queue_page(NULL,NULL,NULL,100) q WHERE q->>'id'=%s",
            (str(entry),),
        ).fetchone()
        self.assertEqual(items[0]["candidates"][0]["id"], str(venue))
        self.q("SELECT app.review_submission(%s,%s,'published','')", (owner, entry))
        self.assertEqual(
            self.q("SELECT co2 FROM app.public_venue(%s)", (venue,)).fetchone()[0], 600
        )

    def test_preview_and_backfill(self):
        original, preview, venue = uuid4(), uuid4(), uuid4()
        for target, event, source in [
            (VENUE, original, "json_import"),
            (venue, preview, "airspot_preview"),
        ]:
            self.q(
                """INSERT INTO app.venues(id,org_id,name,address,location,status,provider_id)
             VALUES(%s,%s,'Synthetic test','Fixture',ST_SetSRID(ST_MakePoint(151.2,-33.88),4326),'public',%s)""",
                (target, ORG, str(original)),
            )
            self.q(
                """WITH m AS (INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,source,published)
              VALUES(%s,gen_random_uuid(),%s,%s,now(),712,%s,true) RETURNING *)
              INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision)
              SELECT venue_id,org_id,device_id,event_id,observed_at,co2,1 FROM m""",
                (ORG, event, target, source),
            )
        self.assertIn(
            (str(preview), "review", [str(original)]),
            list(previews(self.db, {str(preview): str(uuid4())})),
        )
        self.assertIn((str(preview), "duplicate", []), list(previews(self.db, {})))
        self.assertEqual(
            self.q(
                "SELECT count(*) FROM app.public_latest() WHERE id IN (%s,%s)",
                (VENUE, venue),
            ).fetchone()[0],
            1,
        )
        self.assertEqual(
            self.q(
                "SELECT count(*) FROM app.measurements WHERE event_id IN (%s,%s)",
                (original, preview),
            ).fetchone()[0],
            2,
        )
        self.assertNotIn(str(preview), [r[0] for r in previews(self.db, {})])
        batch = prepare(*fixture())
        self.assertEqual(list(readings(self.db, batch))[0][1], "staged")
        self.assertEqual(list(readings(self.db, batch))[0][1], "present")
