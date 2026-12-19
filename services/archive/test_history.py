"""History correctness against the real isolated PostgreSQL database."""
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
import psycopg


class HistoryConsistency(unittest.TestCase):
    def test_unfinished_summaries_late_readings_and_partial_ranges(self):
        dsn = os.getenv('ARCHIVE_TEST_URL')
        if not dsn:
            self.skipTest('ARCHIVE_TEST_URL required')
        with psycopg.connect(dsn, autocommit=True) as db:
            self.assertEqual(db.info.dbname, 'icaan_test')
            org, venue, device = [uuid.uuid4() for _ in range(3)]
            hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) - timedelta(hours=3)
            db.execute("INSERT INTO app.organizations VALUES(%s,'SYNTHETIC history regression')", (org,))
            db.execute("INSERT INTO app.venues(id,org_id,name,location,status) VALUES(%s,%s,'SYNTHETIC history',ST_SetSRID(ST_MakePoint(0,0),4326),'public')", (venue, org))

            def insert(minute, co2, published=True):
                db.execute("INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,source,published) VALUES(%s,%s,%s,%s,%s,%s,'synthetic-history',%s)", (org, device, uuid.uuid4(), venue, hour + timedelta(minutes=minute), co2, published))

            def history():
                with db.transaction():
                    db.execute('SET LOCAL ROLE icaan_api')
                    return db.execute('SELECT * FROM app.public_history(%s,%s,%s)', (venue, hour + timedelta(minutes=5), hour + timedelta(minutes=55))).fetchall()

            try:
                insert(10, 600)
                insert(30, 1000)
                insert(40, 9000, False)
                # Prior-hour readings remain visible before the summary worker runs.
                rows = history()
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0], (hour, 800, 2))
                # Partial refresh requests must never overwrite a whole bucket
                # with only the subset inside the requested minutes.
                db.execute('SELECT app.refresh_summaries(%s,%s)', (hour + timedelta(minutes=5), hour + timedelta(minutes=20)))
                self.assertEqual(db.execute('SELECT samples,co2_sum FROM app.hourly WHERE venue_id=%s AND time=%s', (venue, hour)).fetchone(), (2, 1600))
                insert(50, 1200)
                rows = history()
                self.assertEqual(rows[0][2], 3)
                self.assertAlmostEqual(rows[0][1], 2800 / 3)
                db.execute("UPDATE app.venues SET status='private' WHERE id=%s", (venue,))
                self.assertEqual(history(), [])
            finally:
                for table in ['hourly','daily']:
                    db.execute(f'DELETE FROM app.{table} WHERE venue_id=%s', (venue,))
                db.execute('DELETE FROM app.measurements WHERE org_id=%s', (org,))
                db.execute('DELETE FROM app.venues WHERE id=%s', (venue,))
                db.execute('DELETE FROM app.organizations WHERE id=%s', (org,))
