"""Archive sealed chunks. A successful remote read-back is required before deletion."""
import hashlib
import json
import os
import tempfile
from datetime import datetime,timezone
from pathlib import Path
import boto3
import psycopg
from psycopg import sql
import pyarrow as pa
import pyarrow.parquet as pq

COLUMNS=['org_id','device_id','event_id','venue_id','observed_at','received_at','co2','temperature','humidity','pm25','source','schema_version','quality_flags','published']
SCHEMA=pa.schema([(n,pa.string()) for n in COLUMNS[:4]]+[(n,pa.timestamp('us',tz='UTC')) for n in COLUMNS[4:6]]+[(n,pa.float64()) for n in COLUMNS[6:10]]+ [('source',pa.string()),('schema_version',pa.int32()),('quality_flags',pa.list_(pa.string())),('published',pa.bool_())])

def file_hash(path):
 h=hashlib.sha256()
 with open(path,'rb') as f:
  while block:=f.read(1024*1024):h.update(block)
 return h.hexdigest()

def verify_remote(s3,bucket,key,expected_hash,expected_count,directory):
 path=Path(directory)/'readback.parquet'
 s3.download_file(bucket,key,str(path))
 if file_hash(path)!=expected_hash:raise ValueError('Remote archive checksum mismatch; raw chunk retained')
 if pq.ParquetFile(path).metadata.num_rows!=expected_count:raise ValueError('Remote archive count mismatch; raw chunk retained')

def run():
 required=['ARCHIVE_DATABASE_URL','R2_ENDPOINT','R2_BUCKET','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']
 if any(not os.getenv(k) for k in required):raise SystemExit('Archive environment is incomplete')
 s3=boto3.client('s3',endpoint_url=os.environ['R2_ENDPOINT'],region_name='auto',aws_access_key_id=os.environ['R2_ACCESS_KEY_ID'],aws_secret_access_key=os.environ['R2_SECRET_ACCESS_KEY'])
 bucket=os.environ['R2_BUCKET']
 with psycopg.connect(os.environ['ARCHIVE_DATABASE_URL'],autocommit=True) as db:
  if not db.execute("SELECT pg_try_advisory_lock(52811492)").fetchone()[0]:raise SystemExit('Another archive process owns the lock')
  chunks=db.execute("SELECT chunk_schema,chunk_name,range_start,range_end FROM timescaledb_information.chunks WHERE hypertable_schema='app' AND hypertable_name='measurements' AND range_end<now()-interval '90 days' ORDER BY range_start").fetchall()
  for schema,name,start,end in chunks:
   # Old chunks cannot receive ordinary API ingestion (89-day maximum).
   with tempfile.TemporaryDirectory(prefix='icaan-archive-') as folder:
    path=Path(folder)/'data.parquet';count=0
    with db.transaction():
     with db.cursor(name='archive_rows') as cur,pq.ParquetWriter(path,SCHEMA,compression='zstd') as writer:
      cur.execute(sql.SQL('SELECT {} FROM {}.{} ORDER BY observed_at,device_id,event_id').format(sql.SQL(',').join(map(sql.Identifier,COLUMNS)),sql.Identifier(schema),sql.Identifier(name)))
      while rows:=cur.fetchmany(10000):
       items=[]
       for row in rows:
        item=dict(zip(COLUMNS,row))
        for key in COLUMNS[:4]:item[key]=str(item[key])
        items.append(item)
       writer.write_table(pa.Table.from_pylist(items,schema=SCHEMA));count+=len(items)
    digest=file_hash(path);key=f'measurements/{start:%Y/%m/%d}/{name}-{digest}.parquet'
    s3.upload_file(str(path),bucket,key,ExtraArgs={'ContentType':'application/vnd.apache.parquet','Metadata':{'sha256':digest,'rows':str(count)}})
    verify_remote(s3,bucket,key,digest,count,folder)
    manifest={'schemaVersion':1,'chunk':f'{schema}.{name}','key':key,'sha256':digest,'rows':count,'rangeStart':start.isoformat(),'rangeEnd':end.isoformat(),'verifiedAt':datetime.now(timezone.utc).isoformat()}
    s3.put_object(Bucket=bucket,Key=key+'.manifest.json',Body=json.dumps(manifest).encode(),ContentType='application/json')
    # Refresh exactly the soon-to-be-dropped range before preserving aggregates.
    db.execute('SELECT app.refresh_summaries(%s,%s)',(start,end))
    with db.transaction():
     db.execute('INSERT INTO app.archive_manifests VALUES(%s,%s,%s,%s,now(),%s,%s) ON CONFLICT(chunk_name) DO UPDATE SET verified_at=excluded.verified_at,object_key=excluded.object_key,sha256=excluded.sha256,row_count=excluded.row_count',(name,key,digest,count,start,end))
     dropped=db.execute("SELECT drop_chunks('app.measurements',older_than=>%s::timestamptz,newer_than=>%s::timestamptz)",(end,start)).fetchall()
    print(json.dumps({'archived':name,'rows':count,'dropped':len(dropped)}))
if __name__=='__main__':run()
