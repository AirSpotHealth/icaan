"""Bounded, isolated mixed HTTP/WebSocket load; never calls mapping providers."""
from pathlib import Path
import argparse
import hashlib
import os
import subprocess
import sys

parser = argparse.ArgumentParser()
parser.add_argument("--minutes", type=int, choices=range(1, 61), default=1,
                    metavar="1..60", help="Sustained run after the synchronised burst")
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
env = os.environ.copy()
env["ICAAN_LOAD_TEST"] = "1"
env["ICAAN_LOAD_MINUTES"] = str(args.minutes)
env["LOAD_REPORT"] = str(root / f"artifacts/mixed-load-{args.minutes}m.json")
digest = hashlib.sha256()
if (root / ".git").exists():
    env["ICAAN_LOAD_REVISION"] = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    env["ICAAN_LOAD_DIRTY"] = str(bool(subprocess.check_output(
        ["git", "status", "--porcelain"], cwd=root, text=True).strip())).lower()
else:
    env["ICAAN_LOAD_REVISION"] = "source archive"
    env["ICAAN_LOAD_DIRTY"] = "unknown"
for path in sorted((root / "services/api").rglob("*")):
    if path.suffix == ".go" or path.name in {"go.mod", "go.sum", "Dockerfile"}:
        digest.update(path.relative_to(root).as_posix().encode())
        digest.update(path.read_bytes())
env["ICAAN_LOAD_SOURCE_SHA256"] = digest.hexdigest()
(root / "artifacts").mkdir(exist_ok=True)
raise SystemExit(subprocess.call(
    [sys.executable, str(root / "scripts/go-check.py"), "--integration"],
    cwd=root, env=env))
