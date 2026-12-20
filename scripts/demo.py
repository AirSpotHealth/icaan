"""Launch a disposable local trial. Ctrl+C stops it and removes its own database."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parents[1]
WEB = "http://127.0.0.1:3380"
API = "http://127.0.0.1:3381"


def replace(file, old, new):
    source = Path(file).read_text()
    if source.count(old) != 1:
        raise SystemExit(f"Demo template changed in {file}. Check scripts/demo.py.")
    Path(file).write_text(source.replace(old, new))


def prepare():
    # Only copy versioned sources. Never use a developer's .env, modules or web build.
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "apps/web", "services/api",
                                       "db/migrations", "examples", "scripts", "package.json",
                                       "pnpm-lock.yaml", "pnpm-workspace.yaml", ".env.example",
                                       "docker-compose.yml"], cwd=ROOT)
    for name in tracked.decode().split("\0"):
        if not name or (ROOT / name).is_symlink():
            continue
        Path(name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, name)

    replace("docker-compose.yml", "127.0.0.1:55432:", "127.0.0.1:55439:")
    # These substitutions exist only in the temporary demo build. No switches in production.
    replace("apps/web/app/layout.tsx", "<body>{children}", """<body>
    <nav className="demoBar" aria-label="Local demo">
    Local demo · simulated
    <form method="post" action="http://127.0.0.1:3381/demo/owner"><button>Owner</button></form>
    <form method="post" action="http://127.0.0.1:3381/demo/reviewer"><button>Reviewer</button></form>
    <a href="/">Map</a>
    </nav>{children}""")
    with Path("apps/web/app/explorer.css").open("a") as css:
        css.write("""
.demoBar {display:flex;background:#163b40;color:white;font-size:12px;gap:8px;align-items:center;justify-content:center;height:40px;position:sticky;top:0;z-index:100;}
.demoBar button,.demoBar a {font:inherit;color:white;background:none;padding:4px;border:none;text-decoration:underline;cursor:pointer}
body .map-app {height:calc(100dvh - 40px)}
""")
    replace("apps/web/next.config.ts", "headers: [", """headers: [
          {key:"Content-Security-Policy",value:"connect-src 'self' http://127.0.0.1:3381 ws://127.0.0.1:3381 blob:; img-src 'self' blob: data:; font-src 'self' data:; form-action 'self' http://127.0.0.1:3381"}, """)
    canvas = "apps/web/components/map-canvas.tsx"
    lines = []
    for i in range(-16, 17):
        lines.extend([[[151.2 + .003*i, -34], [151.2 + .003*i, -33.76]],
                      [[151.08, -33.88 + .002*i], [151.32, -33.88 + .002*i]]])
    grid = {"type": "Feature", "properties": {}, "geometry": {"type": "MultiLineString", "coordinates": lines}}
    style = {"version": 8, "sources": {"grid": {"type": "geojson", "data": grid}}, "layers": [
        {"id": "paper", "type": "background", "paint": {"background-color": "#e3f1ee"}},
        {"id": "grid", "type": "line", "source": "grid", "paint": {"line-color": "#fff", "line-width": 3}}
    ]}
    replace(canvas, '"mapbox://styles/mapbox/streets-v12"', json.dumps(style))
    replace(canvas, "[0, 20]", "[151.2, -33.88]")
    replace(canvas, "props.initialCamera?.zoom ?? 2", "props.initialCamera?.zoom ?? 15")
    replace(canvas, "if (!props.initialCamera) positioning.locate(true);", "")


def stop(child):
    if child.poll() is None:
        os.killpg(child.pid, signal.SIGTERM)
        try:
            child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def wait_for(child, url):
    client = build_opener(ProxyHandler({}))
    for _ in range(240):
        if child.poll() is not None:
            raise SystemExit("Demo process exited. See the error above.")
        try:
            with client.open(url, timeout=2) as r:
                if r.status == 200:
                    return
        except OSError:
            time.sleep(.5)
    raise SystemExit("Startup timed out.")


def main(check):
    for port in (3380, 3381, 55439):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", port))
    for tool in ("git", "pnpm", "node", "go", "docker", "bash"):
        if not shutil.which(tool):
            raise SystemExit(f"Missing {tool}. See README prerequisites.")
    keep = ("HOME", "PATH", "TMPDIR", "USER", "LANG", "CI", "GOPATH", "GOCACHE", "PNPM_HOME",
            "COREPACK_HOME", "PLAYWRIGHT_BROWSERS_PATH")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    if os.environ.get("DOCKER_HOST", "").startswith("unix://"):
        env["DOCKER_HOST"] = os.environ["DOCKER_HOST"]
    env.update(COMPOSE_PROJECT_NAME="icaandemo" + secrets.token_hex(6), NEXT_TELEMETRY_DISABLED="1",
               WEB_ORIGIN=WEB, API_INTERNAL_URL=API, NEXT_PUBLIC_API_URL=API, WEB_PORT="3380",
               NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN="pk.isolated-demo")

    def run(*args, **kwargs):
        subprocess.run(args, env=env, check=True, **kwargs)

    with ExitStack() as stack:
        folder = stack.enter_context(tempfile.TemporaryDirectory(prefix="icaan-demo-"))
        stack.callback(os.chdir, Path.cwd())
        os.chdir(folder)
        prepare()
        run(sys.executable, "scripts/init-local.py")
        run("pnpm", "install", "--frozen-lockfile")
        run("pnpm", "build")
        compose = ["docker", "compose"]
        stack.callback(subprocess.run, compose + ["down", "--volumes"], env=env, check=True)
        run(*compose, "up", "-d", "--wait", "db")
        run("bash", "scripts/migrate.sh", stdout=subprocess.DEVNULL)
        run(*compose, "exec", "-T", "db", "createdb", "-U", "postgres", "-T", "icaan", "icaan_demo_test")
        values = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines()
                      if "=" in line and not line.startswith("#"))

        def dsn(user, key):
            return f"postgres://{user}:{values[key]}@127.0.0.1:55439/icaan_demo_test?sslmode=disable"

        api = subprocess.Popen(["go", "test", "-v", "-count=1", "-timeout=0", "-run=^TestLocalDemo$",
                                "./internal/httpapi"], cwd="services/api", start_new_session=True,
                               env=dict(env, ICAAN_DEMO="1", ADMIN_TEST_URL=dsn("postgres", "POSTGRES_PASSWORD"),
                                        INTEGRATION_DATABASE_URL=dsn("icaan_runtime", "API_DB_PASSWORD")))
        stack.callback(stop, api)
        wait_for(api, API + "/healthz")
        web = subprocess.Popen(["node", "scripts/start-web.mjs"], start_new_session=True, env=env)
        stack.callback(stop, web)
        wait_for(web, WEB)
        print(f"Local simulation at {WEB} · Owner applies, Reviewer approves. Ctrl+C removes this demo.", flush=True)
        if check:
            run("node", "scripts/demo-check.mjs")
        else:
            while api.poll() is None and web.poll() is None:
                time.sleep(1)
            raise SystemExit("Demo stopped unexpectedly.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Run the Chromium walkthrough and stop.")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        main(parser.parse_args().check)
    except KeyboardInterrupt:
        print("Demo stopped.")
