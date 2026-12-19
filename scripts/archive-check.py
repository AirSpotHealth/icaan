from pathlib import Path
import os,subprocess,sys
root=Path(__file__).resolve().parents[1];env=os.environ.copy()
for line in (root/'.env').read_text().splitlines():
 if line and not line.startswith('#') and '=' in line:
  k,v=line.split('=',1);env[k]=v
if '--integration' in sys.argv:env['ARCHIVE_TEST_URL']='postgres://postgres:'+env['POSTGRES_PASSWORD']+'@localhost:55432/icaan_test?sslmode=disable'
raise SystemExit(subprocess.call([sys.executable,'-m','unittest','discover','-s','services/archive','-v'],cwd=root,env=env))
