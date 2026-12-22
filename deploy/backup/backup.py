"""Sydney logical backups. Restore only inside a disposable, disconnected container."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
import time
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

import boto3

SYDNEY = ZoneInfo("Australia/Sydney")
ROOT = Path("/var/lib/icaan-backup")
IMAGE = "timescale/timescaledb-ha:pg17.5-ts2.20.3"
PSQL = ["psql", "-XwAtq", "-v", "ON_ERROR_STOP=1"]
# The snapshot includes every logical app table, including hypertable rows.
# Sort fixed-size digests under C collation so ordering is independent of locale.
CHECKS = r"""
SET TIME ZONE 'UTC';
SET datestyle = 'ISO, YMD';
SET intervalstyle = 'postgres';
SET extra_float_digits = 3;
SELECT format(
 'SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(h, '''' ORDER BY h COLLATE "C"),''''),''UTF8'')),''hex'')
  FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,''UTF8'')),''hex'') AS h FROM %I.%I t) f',
 n.nspname||'.'||c.relname,n.nspname,c.relname)
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE (n.nspname='app' OR (n.nspname='public' AND c.relname='schema_migrations'))
 AND c.relkind IN ('r','p') AND NOT c.relispartition
 ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"
\gexec
"""


def parse(lines):
    values = {}
    for line in lines.splitlines():
        name, count, digest = line.split("|")
        if name in values or not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError("Invalid table fingerprint")
        values[name] = [int(count), digest]
    for name in (
        "app.measurements",
        "app.venues",
        "app.archive_manifests",
        "public.schema_migrations",
    ):
        if name not in values:
            raise ValueError("Incomplete catalog")
    return values


def capture(path):
    with sp.Popen(PSQL, stdin=sp.PIPE, stdout=sp.PIPE, text=True) as db:
        try:
            db.stdin.write(
                "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();\n"
            )
            db.stdin.flush()
            snapshot = db.stdout.readline().strip()
            if not re.fullmatch("[0-9A-Fa-f-]+", snapshot):
                raise RuntimeError("Missing snapshot")
            sp.run(
                ["pg_dump", "-w", "-Fc", "--snapshot=" + snapshot, "-f", str(path)],
                check=True,
            )
            output, _ = db.communicate(CHECKS + "ROLLBACK;\n")
            if db.returncode:
                raise RuntimeError("Source checks failed")
            return parse(output)
        finally:
            if db.poll() is None:
                db.kill()


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def upload(s3, bucket, key, path, expected):
    with path.open("rb") as f:
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=f,
            ServerSideEncryption="AES256",
            Metadata={"sha256": expected},
        )
    copy = path.with_suffix(".readback")
    response = s3.get_object(Bucket=bucket, Key=key)
    if (
        response["ServerSideEncryption"] != "AES256"
        or response["Metadata"]["sha256"] != expected
    ):
        raise RuntimeError("Unexpected encryption or metadata")
    with copy.open("wb") as f:
        for chunk in response["Body"].iter_chunks(1024 * 1024):
            f.write(chunk)
    if digest(copy) != expected:
        raise RuntimeError("Remote SHA-256 mismatch")
    return copy


def restore(path, expected):
    name = "icaan-restore-" + uuid.uuid4().hex
    image = sp.check_output(
        ["docker", "image", "inspect", "--format", "{{.Id}}", IMAGE], text=True
    ).strip()
    # No host ports, credentials, bind mounts, or network. Local socket only.
    sp.run(
        [
            "docker",
            "run",
            "--rm",
            "-d",
            "--network=none",
            "--name",
            name,
            "--memory=640m",
            "--cpus=1",
            "--label",
            "icaan.disposable=restore",
            "-e",
            "POSTGRES_HOST_AUTH_METHOD=trust",
            image,
            "postgres",
            "-c",
            "listen_addresses=",
            "-c",
            "shared_buffers=64MB",
            "-c",
            "timescaledb.telemetry_level=off",
        ],
        check=True,
        stdout=sp.DEVNULL,
    )
    try:
        prefix = ["docker", "exec", "-i", name]
        target = ["-U", "postgres", "-d", "postgres"]

        def sql(query):
            return sp.check_output(prefix + PSQL + target, input=query, text=True)

        for _ in range(120):
            if (
                sp.run(
                    prefix + ["pg_isready"] + target,
                    stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL,
                ).returncode
                == 0
            ):
                if (
                    sp.check_output(prefix + ["cat", "/proc/1/comm"], text=True).strip()
                    == "postgres"
                ):
                    break
            time.sleep(1)
        else:
            raise RuntimeError("Isolated server startup timeout")
        sql("""CREATE ROLE icaan_api NOLOGIN;
               CREATE ROLE icaan_runtime NOLOGIN;
               GRANT icaan_api TO icaan_runtime;
               CREATE EXTENSION IF NOT EXISTS timescaledb;
               SELECT timescaledb_pre_restore();""")
        with path.open("rb") as f:
            sp.run(
                prefix + ["pg_restore", "--exit-on-error", "--no-owner"] + target,
                stdin=f,
                check=True,
            )
        actual = parse(sql(CHECKS))
        if actual != expected:
            raise RuntimeError("Recovered table contents or inventory differ")
        sql(
            "SELECT timescaledb_post_restore(); SET ROLE icaan_runtime; SELECT count(*) FROM app.public_latest();"
        )
        print(
            "Recovered and verified",
            len(actual),
            "tables,",
            actual["app.measurements"][0],
            "online readings,",
            actual["app.archive_manifests"][0],
            "archive manifests",
            flush=True,
        )
    finally:
        sp.run(["docker", "rm", "-fv", name], check=True, stdout=sp.DEVNULL)


def monthly_due(now):
    return not (ROOT / ("verified-" + now.strftime("%Y-%m"))).is_file()


def run(now):
    bucket = os.environ["BACKUP_BUCKET"]
    client = boto3.client("s3", region_name="ap-southeast-2")

    # Older system SDKs lack the IfNoneMatch argument. Sign the equivalent header.
    def prevent_replace(request, **kwargs):
        request.headers["If-None-Match"] = "*"

    client.meta.events.register("before-sign.s3.PutObject", prevent_replace)
    key = now.strftime("%Y-%m-%dT%H%M%S%z") + "-" + uuid.uuid4().hex + ".dump"
    with tempfile.TemporaryDirectory(dir=ROOT) as folder:
        path = Path(folder) / "database.dump"
        expected = capture(path)
        sha = digest(path)
        for period in ["daily", "monthly"] if monthly_due(now) else ["daily"]:
            dest = "automated/" + period + "/" + key
            remote = upload(client, bucket, dest, path, sha)
            sp.run(["pg_restore", "--list", str(remote)], check=True, stdout=sp.DEVNULL)
            print("Verified", dest, path.stat().st_size, sha, flush=True)
            if period == "monthly":
                restore(remote, expected)
                (ROOT / ("verified-" + now.strftime("%Y-%m"))).write_text(sha + "\n")
        tmp = ROOT / "success.tmp"
        tmp.write_text(
            json.dumps({"completed": time.time(), "file": key, "sha256": sha}) + "\n"
        )
        tmp.replace(ROOT / "success.json")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["run", "check"])
    now = datetime.now(SYDNEY)
    if parser.parse_args().action == "run":
        run(now)
    else:
        age = time.time() - json.loads((ROOT / "success.json").read_text())["completed"]
        if not 0 <= age < 27 * 3600 or (
            monthly_due(now) and (now.day > 1 or now.hour >= 5)
        ):
            raise SystemExit("Database backup or monthly recovery check overdue")
        print("Current database backup and recovery check")
