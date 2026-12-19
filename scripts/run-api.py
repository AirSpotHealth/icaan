from pathlib import Path
import os,subprocess
root=Path(__file__).resolve().parents[1]
env=os.environ.copy()
for line in (root/'.env').read_text().splitlines():
 if line and not line.startswith('#') and '=' in line:
  k,v=line.split('=',1);env[k]=v
env.setdefault("AUTO_APPROVE_SUBMISSIONS", "true")
try:raise SystemExit(subprocess.call([env.get('GO_BINARY','go'),'run','./cmd/server'],cwd=root/'services/api',env=env))

except KeyboardInterrupt:raise SystemExit(130)
