from pathlib import Path
import secrets
root=Path(__file__).resolve().parents[1]
p=root/'.env'
if p.exists():raise SystemExit('.env already exists; leaving it unchanged')
text=(root/'.env.example').read_text();password=secrets.token_hex(24)
text=text.replace('POSTGRES_PASSWORD=','POSTGRES_PASSWORD='+secrets.token_hex(24),1).replace('API_DB_PASSWORD=','API_DB_PASSWORD='+password,1).replace(':REPLACE@',':'+password+'@')
p.write_text(text);p.chmod(0o600)
print('Created local .env with random credentials; no production access configured.')
