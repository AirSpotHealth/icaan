"""Rehearse recovery of a cloned synthetic database, never preview/production.

Uses Timescale's pre_restore/post_restore sequence and the current schema catalog.
Requires Python 3.13 with the archive requirements installed. No cloud calls.
"""
import base64
import hashlib
import json
import subprocess
import time
import uuid
from pathlib import Path

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]


def run(*args, **kwargs):
    return subprocess.run(['docker', 'compose', 'exec', '-T', 'db', *args],
                          cwd=ROOT, check=True, **kwargs)


def fingerprints(db):
    # New migrations must join the rehearsal automatically. Parent queries include
    # their partitions; Timescale internal chunks are not independent app tables.
    tables = db.execute("""
        SELECT n.nspname,c.relname FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE (n.nspname='app' OR (n.nspname='public' AND c.relname='schema_migrations'))
          AND c.relkind IN ('r','p') AND NOT c.relispartition
        ORDER BY n.nspname,c.relname
    """).fetchall()
    if not tables:
        raise RuntimeError('No application tables found')
    result = {}
    for schema, name in tables:
        table = sql.Identifier(schema, name)
        count = db.execute(sql.SQL(
            'SELECT count(*) FROM (SELECT 1 FROM {} LIMIT 50001) bounded'
        ).format(table)).fetchone()[0]
        if count > 50000:
            raise RuntimeError('Use a dedicated recovery rehearsal for larger datasets')
        count, digest = db.execute(sql.SQL(
            "SELECT count(*),md5(coalesce(string_agg(to_jsonb(t)::text,'' "
            "ORDER BY to_jsonb(t)::text),'')) FROM {} t"
        ).format(table)).fetchone()
        result[f'{schema}.{name}'] = {'rows': count, 'logicalDigest': digest}
    return result


def require_match(db, expected):
    actual = fingerprints(db)
    if actual != expected:
        changed = sorted(name for name in expected.keys() | actual.keys()
                         if expected.get(name) != actual.get(name))
        raise RuntimeError('Restored table contents/inventory differ: ' + ', '.join(changed))


# The database also supports older PNG attachments. Exercise a binary payload
# directly in the isolated clone. Browser tests cover JPEG conversion on upload.
PHOTO = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
)


def seed_recovery_fixtures(db):
    reviewer, legacy, revoked, ordinary = (uuid.uuid4() for _ in range(4))
    db.execute('INSERT INTO app.reviewers(subject) VALUES(%s)', (reviewer,))
    for subject, is_revoked in [(legacy, False), (revoked, True)]:
        db.execute("""INSERT INTO app.identity_links
            (source_issuer,source_subject,target_issuer,target_subject,decision_reference,revoked_at)
            VALUES('https://source.invalid',%s,'https://target.invalid',%s,
                   'Isolated recovery fixture',CASE WHEN %s THEN now() ELSE NULL END)""",
                   (subject, reviewer, is_revoked))
    # Deliberately absent from any hardcoded table list: detects future-schema omissions.
    db.execute('CREATE TABLE app.restore_inventory_probe(value text NOT NULL)')
    db.execute("INSERT INTO app.restore_inventory_probe VALUES('Synthetic recovery fixture only')")
    submission, photo = uuid.uuid4(), uuid.uuid4()
    db.execute("""INSERT INTO app.submissions
        (id,subject,name,address,latitude,longitude,co2,observed_at,instrument)
        VALUES(%s,%s,'Recovery fixture','Isolated test',0,0,700,now(),'Test monitor')""",
        (submission, ordinary))
    db.execute("""INSERT INTO app.submission_photos(id,subject,submission_id,content_type,data)
        VALUES(%s,%s,%s,'image/png',%s)""", (photo, ordinary, submission, PHOTO))
    return reviewer, legacy, revoked, ordinary, photo


def verify_access(db, fixtures, org):
    reviewer, legacy, revoked, ordinary, photo = fixtures
    with db.transaction():
        db.execute('SET LOCAL ROLE icaan_runtime')
        if db.execute('SELECT count(*) FROM app.measurements').fetchone()[0] != 0:
            raise RuntimeError('Restored RLS exposes raw readings without tenant context')
        if org:
            db.execute("SELECT set_config('app.org_id',%s,true)", (str(org[0]),))
            if db.execute('SELECT count(*) FROM app.measurements').fetchone()[0] != org[1]:
                raise RuntimeError('Restored tenant scope differs')
        db.execute('SELECT count(*) FROM app.public_latest()').fetchone()
        for subject, expected in [(reviewer, True), (ordinary, False)]:
            db.execute("SELECT set_config('app.subject',%s,true)", (str(subject),))
            if db.execute('SELECT app.is_reviewer()').fetchone()[0] != expected:
                raise RuntimeError('Restored reviewer authorization differs')
        for subject in (ordinary, reviewer, uuid.uuid4()):
            db.execute("SELECT set_config('app.subject',%s,true)", (str(subject),))
            rows = db.execute('SELECT * FROM app.get_submission_photo(%s)', (photo,)).fetchall()
            if rows != ([('image/png', PHOTO)] if subject in (ordinary, reviewer) else []):
                raise RuntimeError('Restored photo bytes or private access differ')
        for subject, expected in [(legacy, [(reviewer,)]), (revoked, [])]:
            actual = db.execute("SELECT subject FROM app.resolve_legacy_identity(%s,%s,%s)",
                                ('https://source.invalid', subject, 'https://target.invalid')).fetchall()
            if actual != expected:
                raise RuntimeError('Restored active/revoked identity mapping differs')
    for table in ['reviewers', 'identity_links', 'submission_photos']:
        try:
            with db.transaction():
                db.execute('SET LOCAL ROLE icaan_runtime')
                db.execute(sql.SQL('SELECT * FROM {}').format(sql.Identifier('app', table)))
        except psycopg.errors.InsufficientPrivilege:
            continue
        raise RuntimeError('Runtime can enumerate protected rows')


def verify_negative_controls(db, expected, reviewer, photo):
    cases = [
        ('reviewerDeletionDetected', 'DELETE FROM app.reviewers WHERE subject=%s', (reviewer,)),
        ('identityLinkDeletionDetected', 'DELETE FROM app.identity_links WHERE target_subject=%s', (reviewer,)),
        ('photoDeletionDetected', 'DELETE FROM app.submission_photos WHERE id=%s', (photo,)),
        ('newTableOmissionDetected', 'DROP TABLE app.restore_inventory_probe', ()),
    ]
    results = {}
    for name, statement, params in cases:
        # Fault injection only into this invocation's throwaway restored database.
        db.execute('BEGIN')
        try:
            db.execute(statement, params)
            try:
                require_match(db, expected)
            except RuntimeError as error:
                if not str(error).startswith('Restored table contents/inventory differ:'):
                    raise
                results[name] = True
            else:
                raise RuntimeError('Recovery verifier accepted injected data loss: ' + name)
        finally:
            db.execute('ROLLBACK')
    require_match(db, expected)
    return results


def main():
    settings = dict(line.split('=', 1) for line in (ROOT / '.env').read_text().splitlines()
                    if line and not line.startswith('#') and '=' in line)
    params = dict(host='localhost', port=55432, user='postgres', password=settings['POSTGRES_PASSWORD'])
    suffix = uuid.uuid4().hex[:12]
    source_name, target = 'icaan_recovery_source_' + suffix, 'icaan_restore_' + suffix
    folder = ROOT / 'artifacts' / target
    folder.mkdir(mode=0o700, parents=True)
    backup, log = folder / 'database.dump', folder / 'restore.log'
    created = []
    report = {'sourceTemplate': 'icaan_test', 'source': source_name, 'target': target,
              'synthetic': True, 'passed': False,
              'limitations': ['Same local PostgreSQL cluster and extension versions',
                              'Existing cluster roles reused; not a separate-host or PITR test',
                              'Object storage contents not included in a database dump']}
    try:
        # Clone before seeding: neither ICAAN preview nor icaan_test is modified.
        run('createdb', '-U', 'postgres', '-T', 'icaan_test', source_name, stdout=subprocess.DEVNULL)
        created.append(source_name)
        with psycopg.connect(dbname=source_name, **params) as seeded:
            fixtures = seed_recovery_fixtures(seeded)
        with psycopg.connect(dbname=source_name, **params) as source:
            source.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            source.read_only = True
            snapshot = source.execute('SELECT pg_export_snapshot()').fetchone()[0]
            expected = fingerprints(source)
            report['extensions'] = source.execute("SELECT extname,extversion FROM pg_extension WHERE extname IN ('timescaledb','postgis') ORDER BY extname").fetchall()
            org = source.execute('SELECT org_id,count(*) FROM app.measurements GROUP BY org_id ORDER BY count(*) DESC LIMIT 1').fetchone()
            started = time.monotonic()
            with backup.open('wb') as out, log.open('wb') as errors:
                backup.chmod(0o600)
                run('pg_dump', '-U', 'postgres', '-d', source_name, '-Fc', '--snapshot=' + snapshot,
                    stdout=out, stderr=errors)
            report['backupSeconds'] = time.monotonic() - started
        run('createdb', '-U', 'postgres', target, stdout=subprocess.DEVNULL)
        created.append(target)
        with psycopg.connect(dbname=target, autocommit=True, **params) as restored:
            restored.execute('CREATE EXTENSION IF NOT EXISTS timescaledb')
            restored.execute('SELECT timescaledb_pre_restore()')
            started = time.monotonic()
            with backup.open('rb') as data, log.open('ab') as errors:
                run('pg_restore', '-U', 'postgres', '-d', target, '--exit-on-error',
                    stdin=data, stdout=errors, stderr=errors)
            report['restoreSeconds'] = time.monotonic() - started
            require_match(restored, expected)
            verify_access(restored, fixtures, org)
            report['negativeControls'] = verify_negative_controls(restored, expected, fixtures[0], fixtures[4])
            restored.execute('SELECT timescaledb_post_restore()')
            report['checks'] = {'allTableFingerprintsMatch': True, 'catalogInventoryMatch': True,
                                'noContextRLS': True, 'tenantScope': bool(org),
                                'publicReadFunction': True, 'reviewerAuthorization': True,
                                'activeAndRevokedIdentityLinks': True, 'protectedTablesDenied': True,
                                'privatePhotoReadback': True, 'timescalePostRestore': True}
        report['tables'] = expected
        report['backupBytes'] = backup.stat().st_size
        with backup.open('rb') as data:
            report['backupSHA256'] = hashlib.file_digest(data, 'sha256').hexdigest()
        report['passed'] = True
    finally:
        removed = []
        for database in reversed(created):
            result = subprocess.run(['docker', 'compose', 'exec', '-T', 'db', 'dropdb',
                                     '-U', 'postgres', database], cwd=ROOT)
            if result.returncode == 0:
                removed.append(database)
        report['temporaryDatabasesRemoved'] = sorted(removed)
        report['cleanupComplete'] = len(created) == len(removed)
        if not report['cleanupComplete']:
            report['passed'] = False
        (ROOT / 'artifacts' / 'restore-rehearsal.json').write_text(json.dumps(report, indent=2) + '\n')
        if not report['cleanupComplete']:
            raise RuntimeError('Rehearsal cleanup failed; inspect the report for remaining databases')
    print(json.dumps({k: v for k, v in report.items() if k != 'tables'}, indent=2))


if __name__ == '__main__':
    main()
