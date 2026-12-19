"""Run Go checks with credentials loaded from ignored local .env, never printed."""
from pathlib import Path
import os,subprocess,sys
root=Path(__file__).resolve().parents[1]
env=os.environ.copy()
for line in (root/'.env').read_text().splitlines():
 if line and not line.startswith('#') and '=' in line:
  k,v=line.split('=',1);env[k]=v
if '--integration' in sys.argv:
 env['INTEGRATION_DATABASE_URL']=env['DATABASE_URL'].replace('/icaan?','/icaan_test?')
 env['ADMIN_TEST_URL']='postgres://postgres:'+env['POSTGRES_PASSWORD']+'@localhost:55432/icaan_test?sslmode=disable'
go=env.get('GO_BINARY','go')
args = ['test', '-race', './...']
if env.get('ICAAN_LOAD_TEST') == '1':
 args = ['test', '-v', '-race', '-count=1', '-timeout=65m', '-run=^TestMixedLoad$', './internal/httpapi']
raise SystemExit(subprocess.call([go, *args],cwd=root/'services/api',env=env))
