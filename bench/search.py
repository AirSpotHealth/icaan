"""Small real-provider smoke/latency sample, NOT the 240-case coverage gate."""
import json,time,urllib.request,urllib.parse,math,argparse
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--output',default='artifacts/search-smoke.json');p.add_argument('--allow-provider-requests',action='store_true');p.add_argument('--max-credits',type=int,default=0);a=p.parse_args()
if not a.allow_provider_requests or not 2<=a.max_credits<=10:raise SystemExit('External tests disabled. Explicit opt-in and --max-credits=2..10 required.')
cases=[('AU','Sydney Opera House',151.215,-33.857),('AU','State Library Victoria',144.965,-37.809),('AU','Federation Square',144.969,-37.818),('EU','British Library',-.127,51.53),('EU','Rijksmuseum',4.885,52.36),('EU','Brandenburg Gate',13.378,52.516),('NA','New York Public Library',-73.982,40.753),('NA','Toronto Reference Library',-79.387,43.671),('NA','Vancouver Public Library',-123.113,49.28)]
results=[]
for region,q,lon,lat in cases[:a.max_credits//2]:
 params=urllib.parse.urlencode(dict(q=q,west=lon-.1,east=lon+.1,south=lat-.1,north=lat+.1))
 start=time.monotonic()
 try:
  data=json.load(urllib.request.urlopen('http://localhost:8080/api/v1/search?'+params,timeout=10));elapsed=(time.monotonic()-start)*1000
  results.append(dict(region=region,query=q,milliseconds=elapsed,status=data['externalStatus'],places=[{k:r[k] for k in ['name','address','longitude','latitude']} for r in data['places']]))
 except Exception as e:results.append(dict(region=region,query=q,error=type(e).__name__))
 time.sleep(.6)
latencies=sorted(r['milliseconds'] for r in results if 'milliseconds' in r)
report=dict(sample='9 well-known landmarks, not independent coverage validation',network='Local API on Sydney client, live upstream HTTPS; provider cache unknown',p95Ms=latencies[math.ceil(len(latencies)*.95)-1] if latencies else None,results=results)
Path(a.output).write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k!='results'}));print([(r['query'],r.get('status'),len(r.get('places',[]))) for r in results])

if report["p95Ms"] is None or report["p95Ms"]>1000 or any(r.get("status")!="ok" for r in results):raise SystemExit(1)
