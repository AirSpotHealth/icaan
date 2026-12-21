"""Prepare an approved AirSpot snapshot for review. No network or database writes."""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import uuid

VERSION = 1
PROJECT = "example-source-project"
METRICS = {
    "co2": ("ppm", 0, 100000),
    "temperature": ("°C", -80, 100),
    "humidity": ("%", 0, 100),
    "pm25": ("µg/m³", 0, 10000),
}


class Rejected(ValueError):
    """Reason codes contain no raw source content or credentials."""


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def identifier(value):
    if not isinstance(value, str):
        raise Rejected("invalid_identifier")
    try:
        return str(uuid.UUID(value))
    except ValueError:
        raise Rejected("invalid_identifier") from None


def timestamp(value):
    if not isinstance(value, str):
        raise Rejected("invalid_timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Rejected("invalid_timestamp") from None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise Rejected("timezone_required")
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def number(value, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise Rejected("invalid_numeric_value")
    return float(value)


def text(value, maximum, required=False):
    if not isinstance(value, str) or len(value) > maximum or (required and not value.strip()):
        raise Rejected("invalid_text")
    return value


def distance(a, b):
    lat1, lat2 = map(math.radians, (a[0], b[0]))
    dlat, dlon = lat2 - lat1, math.radians(b[1] - a[1])
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371000 * 2 * math.asin(min(1, math.sqrt(h)))


def source_hash(row):
    # SQL JSON aggregates can reorder metrics; this must not change event identity.
    normalized = dict(row)
    values = normalized.get("measurement_values")
    if isinstance(values, list):
        normalized["measurement_values"] = sorted(values, key=canonical)
    return digest(normalized)


def prepare(snapshot, mapping, *, expected_project=PROJECT):
    if not isinstance(snapshot, dict) or not isinstance(mapping, dict):
        raise Rejected("invalid_envelope")
    for document in (snapshot, mapping):
        if type(document.get("version")) is not int or document["version"] != VERSION or document.get("sourceProject") != expected_project:
            raise Rejected("unsupported_source_or_version")
    permission = text(snapshot.get("permissionReference"), 500, True)
    namespace = uuid.uuid5(uuid.NAMESPACE_URL, "https://map.airspothealth.com/" + expected_project)
    captured = timestamp(snapshot.get("snapshotAt"))
    if type(snapshot.get("completeSnapshot")) is not bool:
        raise Rejected("snapshot_coverage_required")
    rows = snapshot.get("records")
    if not isinstance(rows, list) or len(rows) > 50000:
        raise Rejected("records_limit")
    venues = {}
    for item in mapping.get("venues", []):
        if not isinstance(item, dict):
            raise Rejected("invalid_venue_mapping")
        venue_id = identifier(item.get("id"))
        if venue_id in venues:
            raise Rejected("duplicate_venue_mapping")
        venues[venue_id] = {
            "id": venue_id, "orgId": identifier(item.get("orgId")),
            "name": text(item.get("name"), 160, True),
            "address": text(item.get("address", ""), 500),
            "latitude": number(item.get("latitude"), -90, 90),
            "longitude": number(item.get("longitude"), -180, 180),
        }
    organizations = mapping.get("organizations")
    if not isinstance(organizations, dict):
        raise Rejected("organization_mapping_required")
    organizations = {identifier(key) if key != "unassigned" else key: identifier(value)
                     for key, value in organizations.items()}
    assignments = {}
    for item in mapping.get("readings", []):
        if not isinstance(item, dict):
            raise Rejected("invalid_reading_mapping")
        source_id, venue_id = identifier(item.get("sourceId")), identifier(item.get("venueId"))
        if source_id in assignments or venue_id not in venues:
            raise Rejected("invalid_or_duplicate_reading_mapping")
        assignments[source_id] = venue_id
    # Inspect all occurrences before accepting any, so input order cannot decide conflicts.
    grouped = defaultdict(list)
    rejected, excluded, prepared = [], [], []
    for index, row in enumerate(rows):
        try:
            if not isinstance(row, dict):
                raise Rejected("invalid_record")
            source_id = identifier(row.get("id"))
            grouped[source_id].append((row, source_hash(row)))
        except (Rejected, ValueError, TypeError):
            rejected.append({"inputIndex": index, "reason": "invalid_record"})
    duplicates = 0
    used_venues = set()
    for source_id, copies in sorted(grouped.items()):
        if len({checksum for _, checksum in copies}) != 1:
            rejected.append({"sourceId": source_id, "occurrences": len(copies), "reason": "conflicting_source_identity"})
            continue
        row, checksum = copies[0]
        duplicates += len(copies) - 1
        if row.get("status") not in ("public", "approved"):
            excluded.append({"sourceId": source_id, "reason": "not_public_or_approved"})
            continue
        try:
            if source_id not in assignments:
                raise Rejected("venue_mapping_required")
            venue = venues[assignments[source_id]]
            source_org = identifier(row["org_id"]) if row.get("org_id") is not None else "unassigned"
            if organizations.get(source_org) != venue["orgId"]:
                raise Rejected("organization_mapping_mismatch")
            latitude, longitude = number(row.get("latitude"), -90, 90), number(row.get("longitude"), -180, 180)
            if distance((latitude, longitude), (venue["latitude"], venue["longitude"])) > 200:
                raise Rejected("venue_coordinate_mismatch")
            observed, received = timestamp(row.get("timestamp")), timestamp(row.get("created_at"))
            if datetime.fromisoformat(observed) > datetime.fromisoformat(captured) or datetime.fromisoformat(received) > datetime.fromisoformat(captured):
                raise Rejected("timestamp_after_snapshot")
            values = row.get("measurement_values")
            if not isinstance(values, list):
                raise Rejected("invalid_measurements")
            metrics = {}
            for value in values:
                if not isinstance(value, dict) or not isinstance(value.get("type"), str) or value["type"] not in METRICS:
                    raise Rejected("unsupported_measurement")
                metric = value["type"]
                if metric in metrics:
                    raise Rejected("duplicate_measurement")
                if identifier(value.get("measurement_id")) != source_id:
                    raise Rejected("measurement_parent_mismatch")
                unit, low, high = METRICS[metric]
                # Greek mu and micro sign are equivalent spellings, not unit conversions.
                if not isinstance(value.get("unit"), str) or value["unit"].replace("μ", "µ") != unit:
                    raise Rejected("unverified_unit")
                metrics[metric] = number(value.get("value"), low, high)
            if not metrics:
                raise Rejected("empty_measurements")
            source_device = row.get("device_id")
            if source_device is not None:
                text(source_device, 200, True)
            device_key = f"device:{venue['orgId']}:{source_device}" if source_device else f"manual:{source_id}"
            prepared.append({
                "sourceId": source_id, "sourceRecordSHA256": checksum,
                "sourceDeviceId": source_device, "sourceStatus": row["status"],
                "orgId": venue["orgId"], "venueId": venue["id"],
                "deviceId": str(uuid.uuid5(namespace, device_key)),
                "eventId": source_id,
                "observedAt": observed, "sourceReceivedAt": received,
                "originalObservedAt": row["timestamp"], "originalReceivedAt": row["created_at"],
                "measurements": metrics, "source": "airspot_map_import",
                "schemaVersion": 1, "qualityFlags": ["legacy_import"],
            })
            used_venues.add(venue["id"])
        except Rejected as error:
            rejected.append({"sourceId": source_id, "reason": str(error)})
    quarantine_count = sum(item.get("occurrences", 1) for item in rejected)
    counts = {"input": len(rows), "prepared": len(prepared), "excluded": len(excluded),
              "quarantined": quarantine_count, "duplicates": duplicates}
    assert counts["input"] == sum(counts[k] for k in ("prepared", "excluded", "quarantined", "duplicates"))
    return {
        "manifest": {"version": VERSION, "sourceProject": expected_project, "snapshotAt": captured,
                     "completeSnapshot": snapshot["completeSnapshot"], "permissionReference": permission,
                     "snapshotSHA256": digest(snapshot), "mappingSHA256": digest(mapping),
                     "preparationOnly": True, "publishAuthorized": False, "counts": counts},
        "venues": [venues[key] for key in sorted(used_venues)], "records": prepared,
        "quarantine": rejected, "excluded": excluded,
    }


def read_document(path):
    with path.open("rb") as handle:
        raw = handle.read(64 * 1024 * 1024 + 1)
    if len(raw) > 64 * 1024 * 1024:
        raise Rejected("input_file_limit")
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise Rejected("duplicate_json_key")
            result[key] = value
        return result

    def non_finite(_):
        raise Rejected("non_finite_json")

    return json.loads(raw, object_pairs_hook=unique_object, parse_constant=non_finite)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--mapping", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True, help="New restricted directory; existing directories are refused")
    args = parser.parse_args()
    try:
        result = prepare(read_document(args.snapshot), read_document(args.mapping))
        args.output.mkdir(mode=0o700, parents=False, exist_ok=False)
        files = {}
        for name in ("venues", "records", "quarantine", "excluded"):
            raw = canonical(result[name]) + b"\n"
            path = args.output / (name + ".json")
            with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
                handle.write(raw)
            files[path.name] = hashlib.sha256(raw).hexdigest()
        # Manifest is written last; an interrupted directory without it is unusable.
        result["manifest"]["files"] = files
        with os.fdopen(os.open(args.output / "manifest.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as handle:
            handle.write(canonical(result["manifest"]) + b"\n")
        print(json.dumps(result["manifest"]["counts"]))
        return 2 if result["manifest"]["counts"]["quarantined"] else 0
    except (Rejected, OSError, ValueError, TypeError, KeyError) as error:
        # Do not echo paths, source content or raw JSON parser errors.
        print(json.dumps({"error": str(error) if isinstance(error, Rejected) else "invalid_input_or_output"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
