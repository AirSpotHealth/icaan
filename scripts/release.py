"""Prepare a GitHub source release from a green main commit. Dry run by default."""
import argparse
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

REPO = "AirSpotHealth/icaan"
ROOT = Path(__file__).resolve().parents[1]
VERSION = r"v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def api(path):
    return json.loads(run("gh", "api", f"repos/{REPO}/{path}"))


def notes_for(tag, changelog):
    if not re.fullmatch(VERSION, tag):
        raise ValueError("Use vMAJOR.MINOR.PATCH")
    title = f"[{tag[1:]}](https://github.com/{REPO}/releases/tag/{tag})"
    releases = re.split(r"^## ", changelog, flags=re.MULTILINE)[1:]
    if not releases or not releases[0].startswith(title + " — "):
        raise ValueError("Expected the requested version first in CHANGELOG.md")
    header, _, body = releases[0].partition("\n")
    date.fromisoformat(header.split(" — ", 1)[1])
    if changelog.count(title) != 1 or not body.strip():
        raise ValueError("Expected unique, non-empty release notes")
    return body.strip()


def successful_run(runs, sha):
    for run_info in runs:
        if (run_info["head_sha"] == sha and run_info["head_branch"] == "main"
                and run_info["event"] == "push"):
            if run_info["conclusion"] == "success" and run_info["status"] == "completed":
                return run_info["html_url"]
            break
    raise ValueError("The latest main push for this commit must pass Foundation checks")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    sha = run("git", "rev-parse", "HEAD")
    if run("git", "status", "--porcelain") or api("commits/main")["sha"] != sha:
        raise SystemExit("Use a clean checkout of the current AirSpotHealth/icaan main commit")
    tag = args.tag
    notes = notes_for(tag, run("git", "show", f"{sha}:CHANGELOG.md"))
    runs = api(f"actions/workflows/ci.yml/runs?event=push&branch=main&head_sha={sha}")
    checks = successful_run(runs["workflow_runs"], sha)
    if any(item["ref"] == f"refs/tags/{tag}" for item in api(f"git/matching-refs/tags/{tag}")):
        raise SystemExit("Tag exists. Never replace a published version.")
    previous = api("releases?per_page=100")
    for release in previous:
        old = release["tag_name"]
        if re.fullmatch(VERSION, old) and tuple(map(int, old[1:].split("."))) >= tuple(map(int, tag[1:].split("."))):
            raise SystemExit("Choose a higher version")
    with tempfile.TemporaryDirectory() as tmp:
        spec = Path(tmp) / "openapi.json"
        spec.write_bytes(subprocess.check_output(
            ["git", "show", f"{sha}:contracts/openapi.json"], cwd=ROOT))
        checksum = Path(tmp) / "SHA256SUMS"
        checksum.write_text(hashlib.sha256(spec.read_bytes()).hexdigest() + "  openapi.json\n")
        body = Path(tmp) / "notes.md"
        body.write_text(f"{notes}\n\n[Verified build]({checks}) · [Source commit](https://github.com/{REPO}/commit/{sha})\n")
        print(f"{REPO} {tag} at {sha}\n{body.read_text()}\n{checksum.read_text()}")
        if args.publish:
            print(run("gh", "release", "create", tag, str(spec), str(checksum),
                      "--repo", REPO, "--target", sha, "--title", f"iCAAN {tag}",
                      "--notes-file", str(body), "--latest", "--fail-on-no-commits"))


if __name__ == "__main__":
    main()
