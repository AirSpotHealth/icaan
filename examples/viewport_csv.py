"""Export public readings from one bounded viewport. No provider keys needed."""
import argparse
import csv
import json
import sys
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

METRICS = {"co2": "co2_ppm", "temperature": "temperature_c", "humidity": "humidity_percent", "pm25": "pm25_ug_m3"}


def export(snapshot, metric, stream, include_revision=False):
    if snapshot["truncated"]:
        raise ValueError("Narrow the viewport before exporting.")
    writer = csv.writer(stream)
    header = ["venue_id", "observed_at", METRICS[metric]]
    if include_revision:
        header.append("revision")
    writer.writerow(header)
    for point in snapshot["points"]:
        value = point.get("co2" if metric == "co2" else "value")
        if value is not None:
            row = [point["id"], point["observedAt"], value]
            if include_revision:
                row.append(point["revision"])
            writer.writerow(row)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://localhost:8080")
    parser.add_argument("--metric", choices=METRICS, default="co2")
    parser.add_argument("--include-revision", action="store_true", help="Append each point's revision")
    parser.add_argument("--bounds", nargs=4, type=float, default=[151.19, -33.89, 151.23, -33.85],
                        metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    args = parser.parse_args()
    u = urlsplit(args.origin)
    local = u.hostname in {"127.0.0.1", "localhost", "::1"} and u.scheme == "http"
    if not u.hostname or (not local and u.scheme != "https") or u.username or u.password or u.query or u.fragment or u.path not in ("", "/"):
        parser.error("Use a public HTTPS origin or a local HTTP origin without credentials.")
    params = dict(zip(("west", "south", "east", "north"), args.bounds))
    params["metric"] = args.metric
    url = args.origin.rstrip("/") + "/api/v1/map/snapshot?" + urlencode(params)
    with urlopen(Request(url, headers={"User-Agent": "ICAAN-Viewport-CSV/1.0"}), timeout=10) as response:
        export(json.load(response), args.metric, sys.stdout, include_revision=args.include_revision)


if __name__ == "__main__":
    main()
