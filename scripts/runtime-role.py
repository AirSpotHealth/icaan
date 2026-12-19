"""Emit local runtime role DDL; never log the password."""
from pathlib import Path
values=dict(line.split('=',1) for line in Path('.env').read_text().splitlines() if line and not line.startswith('#') and '=' in line)
pw=values['API_DB_PASSWORD']
if len(pw)<24: raise SystemExit('Use a randomly generated password of at least 24 characters')
pw=pw.replace("'","''")
print("DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='icaan_runtime') THEN CREATE ROLE icaan_runtime LOGIN; END IF; END $$;")
print("ALTER ROLE icaan_runtime PASSWORD '"+pw+"'; GRANT icaan_api TO icaan_runtime;")
