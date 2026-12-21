"""Synthetic operator tests in the isolated, rolled-back WP2 suite."""

import os
from pathlib import Path
import unittest
from uuid import uuid4


@unittest.skipUnless(os.getenv("ADMIN_TEST_URL"), "isolated PostgreSQL required")
class VenueIntegrity(unittest.TestCase):
    def setUp(self):
        import psycopg

        self.db = psycopg.connect(os.environ["ADMIN_TEST_URL"])
        self.addCleanup(self.db.close)
        self.assertEqual(self.db.info.dbname, "icaan_test")
        self.assertIn(self.db.info.host, ("localhost", "127.0.0.1"))
        self.q = self.db.execute
        self.org, self.old, self.new = uuid4(), uuid4(), uuid4()
        self.q(
            "INSERT INTO app.organizations(id,name) VALUES(%s,'Synthetic integrity')",
            (self.org,),
        )
        for key, name in [(self.old, "Synthetic-Store"), (self.new, "Synthetic Store")]:
            self.q(
                """INSERT INTO app.venues(id,org_id,name,location,status,place_type)
             VALUES(%s,%s,%s,ST_SetSRID(ST_MakePoint(1,2),4326),'public','retail')""",
                (key, self.org, name),
            )

    def observation(self, key, days):
        sensor, event = uuid4(), uuid4()
        self.q(
            """INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,source,co2,published)
         VALUES(%s,%s,%s,%s,now()-make_interval(days=>%s),'synthetic',650,true)""",
            (self.org, sensor, event, key, days),
        )
        return sensor, event

    def test_fk_checks_insert_and_delete(self):
        from psycopg.errors import ForeignKeyViolation

        with self.assertRaises(ForeignKeyViolation), self.db.transaction():
            self.observation(uuid4(), 1)
        self.observation(self.old, 1)
        with self.assertRaises(ForeignKeyViolation), self.db.transaction():
            self.q("DELETE FROM app.venues WHERE id=%s", (self.old,))

    def test_reviewed_join_and_visibility(self):
        from psycopg.errors import RaiseException

        self.q(Path(__file__).with_name("reviewed_venue.sql").read_text())
        self.q(
            """INSERT INTO app.contribution_sources VALUES(%s,'indoor-json','Synthetic','Test','Fixture',NULL,'test')""",
            (self.org,),
        )
        for key, days in [(self.old, 2), (self.new, 1)]:
            sensor, event = self.observation(key, days)
            self.q(
                "INSERT INTO app.reading_origins VALUES(%s,%s,%s,%s,'indoor-json',%s)",
                (event, sensor, key, self.org, event),
            )
            self.q(
                """INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision)
                VALUES(%s,%s,%s,%s,now()-make_interval(days=>%s),650,1)""",
                (key, self.org, sensor, event, days),
            )
        join = "SELECT pg_temp.join_legacy_venue(%s,%s,1,1)"
        with self.assertRaises(RaiseException), self.db.transaction():
            self.q(
                "UPDATE app.venues SET address='Other branch' WHERE id=%s", (self.old,)
            )
            self.q(join, (self.old, self.new))
        self.q(
            """UPDATE app.venues SET provider='airspot',
                    provider_id=lower(name)||'|2.0000|1.0000' WHERE id IN (%s,%s)""",
            (self.old, self.new),
        )
        with self.assertRaises(RaiseException), self.db.transaction():
            self.q(
                "UPDATE app.venues SET provider_id='different-id' WHERE id=%s",
                (self.old,),
            )
            self.q(join, (self.old, self.new))
        for count in (1, 0):
            self.assertEqual(self.q(join, (self.old, self.new)).fetchone(), (count,))
        for key in (self.old, self.new):
            self.assertEqual(
                self.q("SELECT app.public_venue_id(%s)", (key,)).fetchone(), (self.new,)
            )
            self.assertEqual(
                self.q(
                    """SELECT sum(count) FROM app.public_history_metrics(
             app.public_venue_id(%s),now()-interval '3 days',now())""",
                    (key,),
                ).fetchone(),
                (2,),
            )
        self.q("UPDATE app.venues SET status='private' WHERE id=%s", (self.new,))
        self.assertIsNone(
            self.q(
                "SELECT id FROM app.public_venue(app.public_venue_id(%s))", (self.old,)
            ).fetchone()
        )
