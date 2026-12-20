"""Read AirGradient's local API. Upload only with --send. See docs/airgradient.md."""
import argparse
from datetime import datetime, timezone
from http.client import HTTPException
from ipaddress import ip_address, ip_network
import json
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener
from uuid import UUID, uuid4

from upload_batch import NoRedirects, UploadError, endpoint, reject_constant, upload

DEMO = "http://127.0.0.1:3381"
NETWORKS = tuple(map(ip_network, ["192.168.0.0/16", "172.16.0.0/12", "10.0.0.0/8"]))


def sensor_url(origin):
    if origin != DEMO:
        if not origin.startswith("http://"):
            raise ValueError("Use http:// followed by the monitor's LAN IP or .local name.")
        host = origin[7:]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+\.local", host):
            if not any(ip_address(host) in network for network in NETWORKS):
                raise ValueError("Use the monitor's private IPv4 address.")
    return origin + "/measures/current"


def poll(origin):
    with build_opener(ProxyHandler({}), NoRedirects()).open(sensor_url(origin), timeout=8) as response:
        raw = response.read(65537)
        if response.status != 200 or len(raw) > 65536:
            raise ValueError("Unexpected sensor response.")
    return json.loads(raw, parse_constant=reject_constant)


def readings(sample):
    if not isinstance(sample, dict):
        raise ValueError("Expected a JSON object from /measures/current.")
    values = {}
    for field, metric, low, high in [
        ("rco2", "co2", 1, 100000), ("atmp", "temperature", -100, 150),
        ("rhum", "humidity", 0, 100), ("pm02", "pm25", 0, 100000),
    ]:
        value = sample.get(field)
        if field != "rco2" and (value is None or (field != "atmp" and value == -1)):
            continue
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError(f"Invalid or missing {field}. Check monitor sensors and warm-up.")
        values[metric] = value
    return values


def deliver(sensor, base, device, token, directory):
    device = str(UUID(device))
    url = urlsplit(endpoint(base))
    if sensor == DEMO and base != DEMO:
        raise UploadError("The simulator can only send to the disposable demo.")
    if not token:
        raise UploadError("Set ICAAN_DEVICE_TOKEN.")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    pending = directory / (device + ".json")
    if not pending.exists():
        sample = poll(sensor)
        if isinstance(sample, dict) and sample.get("simulated") and base != DEMO:
            raise UploadError("Simulated data may only be sent to the demo.")
        values = readings(sample)
        event = dict(values, id=str(uuid4()), observedAt=datetime.now(timezone.utc).isoformat(),
                     source="AirGradient", schemaVersion=1, qualityFlags=[])
        body = json.dumps(dict(deviceId=device, events=[event], backfill=False))
        # Link a complete, private file into place without overwriting an unacknowledged poll.
        with tempfile.NamedTemporaryFile(dir=directory, mode="w") as tmp:
            json.dump(dict(api=url.geturl(), sensor=sensor, body=body), tmp)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.link(tmp.name, pending)
    saved = json.loads(pending.read_text())
    if saved["api"] != url.geturl() or saved["sensor"] != sensor:
        raise UploadError("Pending sample belongs to another origin. Reconcile it before switching.")
    payload = saved["body"].encode()
    if json.loads(payload)["deviceId"] != device:
        raise UploadError("Pending sample belongs to another device.")
    result = upload(base, token, payload, 1)
    pending.unlink()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sensor", help="Local HTTP origin, e.g. http://192.168.1.42")
    parser.add_argument("--send", action="store_true")
    parser.add_argument("--interval", type=int, help="Seconds between polls (minimum 60). Default once.")
    args = parser.parse_args()
    if args.interval is not None and (args.interval < 60 or not args.send):
        parser.error("--interval requires --send and at least 60 seconds")
    try:
        if not args.send:
            print("Local preview only:", json.dumps(readings(poll(args.sensor))))
            return
        while True:
            result = deliver(args.sensor, os.environ["ICAAN_API_URL"], os.environ["ICAAN_DEVICE_ID"],
                             os.environ["ICAAN_DEVICE_TOKEN"], Path.home() / ".icaan" / "outbox")
            print(json.dumps(result), flush=True)
            if not args.interval:
                return
            time.sleep(args.interval)
    except UploadError as exc:
        parser.exit(1, f"{exc}\n")
    except (OSError, ValueError, HTTPException, KeyError, TypeError, RecursionError) as exc:
        parser.exit(1, f"{type(exc).__name__}: check the LAN address, measurements, device settings and ~/.icaan/outbox. See docs/airgradient.md.\n")


if __name__ == "__main__":
    main()
