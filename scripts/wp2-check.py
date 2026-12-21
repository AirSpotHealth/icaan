"""Run the local reconciliation suite using the dedicated Compose test database."""

from pathlib import Path
import os
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
settings = dict(
    line.split("=", 1)
    for line in (root / ".env").read_text().splitlines()
    if line and not line.startswith("#") and "=" in line
)
env = os.environ.copy()
env["ADMIN_TEST_URL"] = (
    "postgres://postgres:"
    + settings["POSTGRES_PASSWORD"]
    + "@localhost:55432/icaan_test?sslmode=disable"
)
raise SystemExit(
    subprocess.call(
        [
            sys.executable,
            "-m",
            "unittest",
            "discover",
            "-s",
            "services/migration",
            "-v",
        ],
        cwd=root,
        env=env,
    )
)
