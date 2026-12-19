"""Rollback-only tile comparison. Fixed local test DB; never persists synthetic venues."""
import base64
import json
import math
from pathlib import Path
import platform
import statistics
import subprocess
import time
import uuid
import psycopg

root = Path(__file__).resolve().parents[2]
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if line and not line.startswith('#') and '=' in line)
z = 15
x = math.floor((151.2 + 180) / 360 * 2**z)
y = math.floor((1 - math.asinh(math.tan(math.radians(-33.88))) / math.pi) / 2 * 2**z)
old = (root / 'db/migrations/008_map_filters.sql').read_text().replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
new = (root / 'db/migrations/020_tile_observation_time.sql').read_text()
conn = psycopg.connect(host='127.0.0.1', port=55432, dbname='icaan_test', user='postgres', password=env['POSTGRES_PASSWORD'])
org = str(uuid.uuid4())
try:
    with conn.cursor() as cur:
        cur.execute('SELECT current_database(),version()')
        database, version = cur.fetchone()
        assert database == 'icaan_test'
        cur.execute("SET LOCAL statement_timeout='10s'")
        cur.execute("INSERT INTO app.organizations VALUES(%s,'ISOLATED rollback-only tile fixture')", (org,))
        cur.execute('''CREATE TEMP TABLE label_fixture ON COMMIT DROP AS
          WITH box AS (SELECT ST_TileEnvelope(%s,%s,%s) b)
          SELECT ('00000000-0000-4000-8000-'||lpad(to_hex(i+1),12,'0'))::uuid id,
            ST_Transform(ST_SetSRID(ST_MakePoint(
              ST_XMin(b)+((i %% 100)+0.5)/100*(ST_XMax(b)-ST_XMin(b)),
              ST_YMin(b)+((i/100)+0.5)/100*(ST_YMax(b)-ST_YMin(b))),3857),4326) location,
            25000+(i %% 2) co2,
            '2020-01-01'::timestamptz+(i %% 2)*interval '1 day' observed_at,
            'public'::text status
          FROM generate_series(0,9999) i,box''', (z,x,y))
        cur.execute("INSERT INTO label_fixture SELECT gen_random_uuid(),location,co2,observed_at,'private' FROM label_fixture LIMIT 1")
        cur.execute("INSERT INTO label_fixture SELECT gen_random_uuid(),location,co2,observed_at,'pending' FROM label_fixture LIMIT 1")
        cur.execute("INSERT INTO app.venues(id,org_id,name,location,status) SELECT id,%s,'ISOLATED tile fixture',location,status FROM label_fixture", (org,))
        cur.execute('''INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision)
          SELECT id,%s,gen_random_uuid(),gen_random_uuid(),observed_at,co2,1 FROM label_fixture''', (org,))
        cur.execute("UPDATE app.latest SET temperature=CASE WHEN co2=25001 THEN -3.5 END,humidity=0,pm25=10.25 WHERE org_id=%s",(org,))
        cur.execute('SELECT id::text,ST_Y(location),ST_X(location),co2,status FROM label_fixture ORDER BY id')
        points = [dict(zip(('id','latitude','longitude','co2','status'),row)) for row in cur.fetchall()]
        history_venue = next(point['id'] for point in points if point['status'] == 'public')
        cur.execute("""INSERT INTO app.measurements(org_id, device_id, event_id, venue_id, observed_at, co2, source, published)
          SELECT %s, gen_random_uuid(), gen_random_uuid(), %s, hour, 740, 'fixture', true
          FROM generate_series('2020-01-01'::timestamptz, '2020-01-01 23:00Z', interval '1 hour') hour""",
          (org, history_venue))
        tile_times = []
        def tile(zoom=z, tx=x, ty=y, low=25000, high=25001, since=None, until=None, metric=None):
            started = time.perf_counter()
            if metric is None:
                cur.execute('SELECT app.filtered_tile(%s,%s,%s,%s,%s,%s,%s)', (zoom,tx,ty,low,high,since,until))
            else:
                cur.execute('SELECT app.metric_tile(%s,%s,%s,%s,%s,%s,%s,%s)', (zoom,tx,ty,low,high,since,until,metric))
            result = bytes(cur.fetchone()[0])
            if current_tile:
                tile_times.append((time.perf_counter() - started) * 1000)
            return result
        runs=[]
        for mode, sql in [('circles',old),('bounded_labels',new),('bounded_labels',new),('circles',old)]:
            current_tile = mode == "bounded_labels"
            cur.execute(sql)
            cur.execute('SET LOCAL ROLE icaan_api')
            for _ in range(2): tile()
            times=[]
            for _ in range(15):
                start=time.perf_counter()
                data=tile()
                times.append((time.perf_counter()-start)*1000)
            runs.append(dict(mode=mode,samplesMs=times,medianMs=statistics.median(times),p95Ms=sorted(times)[math.ceil(.95*len(times))-1],tileBytes=len(data)))
            cur.execute('RESET ROLE')
        cur.execute(new)
        cur.execute('SET LOCAL ROLE icaan_api')
        current_tile = True
        cases = dict(street=tile(), filtered=tile(low=25000,high=25000),
          dated=tile(since='2020-01-02',until='2020-01-03'),
          broad=tile(12,x//8,y//8), empty=tile(low=99999,high=100000),
          same=tile())
        for metric in ['temperature','humidity','pm25']:
            cases[metric]=tile(metric=metric)
            cases[metric+'_broad']=tile(12,x//8,y//8,metric=metric)
            cases[metric+'_empty']=tile(low=99999,high=100000,metric=metric)
        cases['temperature_missing']=tile(low=25000,high=25000,metric='temperature')
        for metric in [None,'humidity',None,'humidity']:
            for _ in range(2): tile(metric=metric)
            times=[]
            for _ in range(15):
                start=time.perf_counter(); data=tile(metric=metric)
                times.append((time.perf_counter()-start)*1000)
            runs.append(dict(mode='default' if metric is None else 'metric_'+metric,samplesMs=times,medianMs=statistics.median(times),p95Ms=sorted(times)[math.ceil(.95*len(times))-1],tileBytes=len(data)))
        reads = {
            'revision': ("SELECT value FROM app.revision", ()),
            'snapshot': ("SELECT *, NULL::float8 AS value FROM app.public_latest() WHERE longitude BETWEEN 151 AND 152 AND latitude BETWEEN -34 AND -33 AND co2 BETWEEN 25000 AND 25001 ORDER BY id LIMIT 2001", ()),
            'metric_snapshot': ("SELECT * FROM app.public_map_measurement('humidity') WHERE longitude BETWEEN 151 AND 152 AND latitude BETWEEN -34 AND -33 AND co2 BETWEEN 25000 AND 25001 ORDER BY id LIMIT 2001", ()),
            'search': ("SELECT * FROM app.public_latest() WHERE position(lower(%s) in lower(name||' '||address))>0 ORDER BY name LIMIT 10", ('tile fixture',)),
            'detail': ("SELECT * FROM app.public_venue(%s)", (history_venue,)),
            'history': ("SELECT * FROM app.public_history_metrics(%s,'2020-01-01','2020-01-02')", (history_venue,)),
        }
        query_times = {'tiles': tile_times}
        for name, (query, parameters) in reads.items():
            samples = []
            for _ in range(15):
                started = time.perf_counter()
                cur.execute(query, parameters)
                assert cur.fetchall(), name
                samples.append((time.perf_counter() - started) * 1000)
            query_times[name] = samples
        # Public credentials cannot query private projections directly.
        cur.execute('SELECT count(*) FROM app.latest WHERE org_id=%s', (org,))
        assert cur.fetchone()[0] == 0
        cur.execute('RESET ROLE')
        checkout = (root / '.git').exists()
        report=dict(source=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip() if checkout else 'source archive',
          workingTree=subprocess.check_output(['git','status','--porcelain'],cwd=root,text=True).strip() != '' if checkout else None,timestamp=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),
          host=platform.platform(),postgres=version,dataset='10000 public + 2 private/pending; one street tile; rollback-only',
          scope='Warm local tile query, loopback transfer, 15 samples per ABBA block. Not full 90-day capacity or production load.',
          querySamplesMs=query_times,z=z,x=x,y=y,runs=runs,points=points,tiles={key:base64.b64encode(value).decode() for key,value in cases.items()})
finally:
    conn.rollback()
    with conn.cursor() as cur:
        cur.execute('SELECT count(*) FROM app.organizations WHERE id=%s', (org,))
        assert cur.fetchone()[0] == 0, 'synthetic organisation must be rolled back'
    conn.close()
print(json.dumps(report))
