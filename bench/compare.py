"""Isolated storage comparison. Synthetic fixtures NEVER enter the preview DB.
Run with BENCH_DATABASE_URL pointing to a database ending in _bench.
"""
import argparse,json,os,time,uuid,statistics
from datetime import datetime,timedelta,timezone
import psycopg
from psycopg import sql
p=argparse.ArgumentParser();p.add_argument('--days',type=int,default=1);p.add_argument('--devices',type=int,default=1000);p.add_argument('--output',default='artifacts/storage-benchmark.json');a=p.parse_args()
if not 1<=a.days<=90 or not 1<=a.devices<=1000:raise SystemExit('Supported range: 1–90 days, 1–1000 devices')
dsn=os.environ['BENCH_DATABASE_URL']
with psycopg.connect(dsn,autocommit=True) as db:
 if not db.info.dbname.endswith('_bench'):raise SystemExit('Refusing database without _bench suffix')
 db.execute('CREATE EXTENSION IF NOT EXISTS timescaledb');db.execute('CREATE SCHEMA IF NOT EXISTS bench')
 run=uuid.uuid4().hex[:8];start=datetime.now(timezone.utc).replace(hour=0,minute=0,second=0,microsecond=0)-timedelta(days=a.days)
 result={'synthetic':True,'devices':a.devices,'days':a.days,'eventsPerLayout':a.days*a.devices*1440,'startedAt':datetime.now(timezone.utc).isoformat(),'databaseVersion':db.execute('SELECT version()').fetchone()[0],'layouts':[],'notes':['Direct database benchmark, not HTTP/browser capacity proof','Fixtures are retained for inspection; no production tables touched','No compression: tested Timescale columnstore is incompatible with raw-table RLS','Raw measurement storage only; excludes event-key registry, outbox and metadata; direct owner SQL, not runtime RLS enforcement']}
 for layout in ['native','timescale']:
  table=f'{layout}_{run}';name=sql.Identifier('bench',table)
  suffix=sql.SQL(' PARTITION BY RANGE(observed_at)') if layout=='native' else sql.SQL('')
  db.execute(sql.SQL('CREATE TABLE {}(org_id uuid NOT NULL,device_id uuid NOT NULL,event_id uuid NOT NULL,venue_id uuid NOT NULL,observed_at timestamptz NOT NULL,received_at timestamptz NOT NULL,co2 float8 NOT NULL,temperature float8,humidity float8,pm25 float8,source text NOT NULL,schema_version int NOT NULL,quality_flags text[] NOT NULL, published boolean NOT NULL,PRIMARY KEY(device_id,observed_at,event_id)){}').format(name,suffix))
  if layout=='timescale':db.execute("SELECT create_hypertable(%s,by_range('observed_at',INTERVAL '1 day'))",('bench.'+table,))
  else:
   for day in range(a.days):
    lower=start+timedelta(days=day);upper=lower+timedelta(days=1)
    db.execute(sql.SQL('CREATE TABLE {} PARTITION OF {} FOR VALUES FROM ({}) TO ({})').format(sql.Identifier('bench',table+'_'+str(day)),name,sql.Literal(lower),sql.Literal(upper)))
  db.execute(sql.SQL('CREATE INDEX ON {}(venue_id,observed_at DESC)').format(name));beg=time.monotonic()
  for day in range(a.days):
   db.execute(sql.SQL("INSERT INTO {} SELECT md5('test-org')::uuid,md5(device::text)::uuid,md5((device*1000000+%s*1440+minute)::text)::uuid,md5(device::text)::uuid,%s::timestamptz+minute*interval '1 minute',now(),400+(device*17+minute*7)%%1600,20+(device%%10),40+(device%%30),device%%20,'synthetic-benchmark',1,ARRAY['SYNTHETIC'],true FROM generate_series(1,%s) device CROSS JOIN generate_series(0,1439) minute").format(name),(day,start+timedelta(days=day),a.devices))
  elapsed=time.monotonic()-beg;db.execute(sql.SQL('ANALYZE {}').format(name));timings=[]
  for _ in range(30):
   before=time.monotonic();db.execute(sql.SQL("SELECT date_trunc('hour',observed_at),avg(co2),count(*) FROM {} WHERE venue_id=md5('1')::uuid AND observed_at>=%s GROUP BY 1 ORDER BY 1").format(name),(start,)).fetchall();timings.append((time.monotonic()-before)*1000)
  if layout=='timescale':size=db.execute('SELECT total_bytes FROM hypertable_detailed_size(%s)',('bench.'+table,)).fetchone()[0]
  else:size=db.execute('SELECT sum(pg_total_relation_size(relid)) FROM pg_partition_tree(%s)',('bench.'+table,)).fetchone()[0]
  result['layouts'].append({'layout':layout,'table':'bench.'+table,'insertSeconds':elapsed,'eventsPerSecond':a.days*a.devices*1440/elapsed,'bytesIncludingIndexes':int(size),'historyMsP50':statistics.median(timings),'historyMsP95':sorted(timings)[28]})
 from pathlib import Path
 out=Path(a.output);out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2))
