"""Load local credentials without printing them; use a separate synthetic database."""
from pathlib import Path
import os,subprocess,sys,shutil
root=Path(__file__).resolve().parents[1]
env=os.environ.copy()
for line in (root/'.env').read_text().splitlines():
 if line and not line.startswith('#') and '=' in line:
  k,v=line.split('=',1);env[k]=v
# Two full layouts exceed available disk on many developer machines. This is a
# capacity guard, not a substitute for measuring the full retention window.
if '--days' in sys.argv:
 days=int(sys.argv[sys.argv.index('--days')+1])
 if days>7 and shutil.disk_usage(root).free<150*1024**3:
  raise SystemExit('Full-scale comparison needs at least 150 GiB free as a conservative safety gate; use a dedicated benchmark host.')
env['BENCH_DATABASE_URL']='postgres://postgres:'+env['POSTGRES_PASSWORD']+'@localhost:55432/icaan_bench?sslmode=disable'
raise SystemExit(subprocess.call([sys.executable,str(root/'bench/compare.py'),*sys.argv[1:]],cwd=root,env=env))
