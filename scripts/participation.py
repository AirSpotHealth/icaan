"""Exercise the browser through Go and PostgreSQL, with test identities only."""
import os
from pathlib import Path
import subprocess
from urllib.parse import quote

root = Path(__file__).resolve().parents[1]
os.chdir(root)
env = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines()
           if "=" in line and not line.startswith("#"))
db = ["docker", "compose", "exec", "-T", "db"]
name = "icaan_browser_test"
# Require the local disposable template created before loading any real data.
check = subprocess.check_output(db + ["psql", "-U", "postgres", "-d", "icaan", "-Atc",
    "SELECT NOT EXISTS (SELECT FROM app.venues) AND NOT EXISTS (SELECT FROM app.submissions) "
    "AND NOT EXISTS (SELECT FROM app.identities) AND NOT EXISTS (SELECT FROM app.reviewers)"])
if check.strip() != b"t":
    raise SystemExit("Use an empty isolated checkout before importing any data.")
subprocess.run(db + ["createdb", "-U", "postgres", "-T", "icaan", name], check=True)
try:
    def url(user, key):
        return f"postgres://{user}:{quote(env[key], safe='')}@127.0.0.1:55432/{name}?sslmode=disable"

    # Run destructive test-account checks only after the browser scenarios finish.
    for pattern in ("^TestParticipationBrowser$", "^TestAccountControls"):
        subprocess.run([os.getenv("GO_BINARY", "go"), "test", "-count=1", "-v", "-timeout=5m",
                        f"-run={pattern}", "./internal/httpapi"],
                       cwd=root / "services/api", check=True,
                       env={**os.environ, "ICAAN_PARTICIPATION": "1",
                            "INTEGRATION_DATABASE_URL": url("icaan_runtime", "API_DB_PASSWORD"),
                            "ADMIN_TEST_URL": url("postgres", "POSTGRES_PASSWORD")})
finally:
    subprocess.run(db + ["dropdb", "-U", "postgres", name], check=True)
