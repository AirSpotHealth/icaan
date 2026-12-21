"""Local preview import of CC0 IndoorCO2Map records; preserves original dates.

Requires an explicit timezone for source timestamps without offsets. Skips other
countries rather than silently applying the same timezone worldwide.
"""
import argparse,json,uuid,hashlib
from datetime import datetime,timedelta,timezone
from pathlib import Path
from zoneinfo import ZoneInfo
p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('--timezone',required=True);p.add_argument('--country',required=True);p.add_argument('--limit',type=int,default=100);args=p.parse_args()
records=json.loads(Path(args.source).read_text());org=str(uuid.uuid5(uuid.NAMESPACE_URL,'https://indoorco2map.com/'))
def uid(value):return str(uuid.uuid5(uuid.NAMESPACE_URL,value))
def quote(v):return "'"+str(v).replace("'","''")+"'"
print('BEGIN;')
print(f"INSERT INTO app.organizations VALUES({quote(org)},'IndoorCO2Map CC0 archive') ON CONFLICT DO NOTHING;")
seen=0;start=None;end=None
for r in records:
 if r.get('countryID')!=args.country:continue
 if seen>=args.limit:break
 samples=r.get('co2readings') or []
 if not samples or not r.get('startOfMeasurement'):continue
 original=datetime.fromisoformat(r['startOfMeasurement']);assumed=original.tzinfo is None
 if assumed:
  zone=ZoneInfo(args.timezone)
  candidates={original.replace(tzinfo=zone,fold=fold).astimezone(timezone.utc) for fold in (0,1)}
  valid=[instant for instant in candidates if instant.astimezone(zone).replace(tzinfo=None)==original]
  if len(valid)!=1:raise SystemExit("Ambiguous or nonexistent local measurement time requires review")
  original=valid[0]
 original=original.astimezone(timezone.utc)
 venue=uid(f"osm:{r['nwrtype']}:{r['nwrID']}");device=uid('indoorco2map:'+str(seen)+':'+r['startOfMeasurement']);key=hashlib.sha256(device.encode()).hexdigest()
 print(f"INSERT INTO app.venues(id,org_id,name,address,location,status,provider,provider_id) VALUES({quote(venue)},{quote(org)},{quote(r.get('name') or 'Unnamed venue')},{quote(r.get('nuts3Name',''))},ST_SetSRID(ST_MakePoint({float(r['longitude'])},{float(r['latitude'])}),4326),'public','osm',{quote(str(r['nwrtype'])+str(r['nwrID']))}) ON CONFLICT DO NOTHING;")
 print(f"INSERT INTO app.devices(id,org_id,key_hash,revoked,auto_publish) VALUES({quote(device)},{quote(org)},{quote(key)},true,false) ON CONFLICT DO NOTHING;")
 for i,value in enumerate(samples):
  at=original+timedelta(minutes=(float(r.get('offset',0))+i*float(r.get('interval',1))))
  event=uid(device+':'+str(i));co2=float(value);start=min(start or at,at);end=max(end or at,at)
  flags="ARRAY['legacy_import','timezone_assumed']" if assumed else "ARRAY['legacy_import']"
  print(f"INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,source,quality_flags,published) VALUES({quote(org)},{quote(device)},{quote(event)},{quote(venue)},{quote(at.isoformat())},{co2},'indoorco2map_cc0',{flags},true) ON CONFLICT DO NOTHING;")
  print(f"INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,revision) VALUES({quote(venue)},{quote(org)},{quote(device)},{quote(event)},{quote(at.isoformat())},{co2},0) ON CONFLICT(venue_id) DO UPDATE SET device_id=excluded.device_id,event_id=excluded.event_id,observed_at=excluded.observed_at,co2=excluded.co2 WHERE excluded.observed_at>app.latest.observed_at;")
 seen+=1
if start:
 start=start.replace(hour=0,minute=0,second=0,microsecond=0);end=end.replace(hour=0,minute=0,second=0,microsecond=0)+timedelta(days=1)
 print(f"SELECT app.refresh_summaries({quote(start.isoformat())},{quote(end.isoformat())});")
print('COMMIT;')
