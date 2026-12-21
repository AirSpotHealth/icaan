"""Isolated source fixtures only; no real AirSpot records or database writes."""
import copy
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

from prepare import PROJECT, Rejected, prepare, read_document

SOURCE = "00000000-0000-4000-8000-000000000001"
SECOND = "00000000-0000-4000-8000-000000000002"
ORG = "00000000-0000-4000-8000-000000000003"
VENUE = "00000000-0000-4000-8000-000000000004"
OTHER_VENUE = "00000000-0000-4000-8000-000000000005"
OTHER_ORG = "00000000-0000-4000-8000-000000000006"


def fixture():
    row = {
        "id": SOURCE, "status": "approved", "org_id": ORG, "device_id": "fixture-device",
        "timestamp": "2026-11-04T11:00:00+11:00", "created_at": "2026-11-04T00:01:00Z",
        "latitude": -33.88, "longitude": 151.2,
        "notes": "PRIVATE-FIXTURE-NOTE", "user_id": "PRIVATE-FIXTURE-SUBJECT",
        "image_url": "https://private.fixture/photo", "organizations": {"email":"private@fixture.invalid"},
        "measurement_values": [
            {"measurement_id": SOURCE, "type": "co2", "unit": "ppm", "value": 0},
            {"measurement_id": SOURCE, "type": "temperature", "unit": "°C", "value": -3.5},
            {"measurement_id": SOURCE, "type": "humidity", "unit": "%", "value": 0},
            {"measurement_id": SOURCE, "type": "pm25", "unit": "μg/m³", "value": 0},
        ],
    }
    snapshot = {"version": 1, "sourceProject": PROJECT, "permissionReference":"ISOLATED TEST ONLY",
                "snapshotAt":"2026-11-04T01:00:00Z", "completeSnapshot":False, "records":[row]}
    mapping = {"version":1,"sourceProject":PROJECT,"organizations":{ORG:ORG},
               "venues":[{"id":VENUE,"orgId":ORG,"name":"Isolated venue","address":"Fixture only",
                          "latitude":-33.88,"longitude":151.2}],
               "readings":[{"sourceId":SOURCE,"venueId":VENUE}]}
    return snapshot, mapping


class PreparationTests(unittest.TestCase):
    def test_preview_rejects_both_dst_discontinuities(self):
        script = Path(__file__).resolve().parents[2] / "scripts/import-indoorco2map.py"
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "preview.json"
            for stamp in ("2026-04-05T02:30:00", "2026-10-04T02:30:00"):
                source.write_text(json.dumps([dict(countryID="AU", co2readings=[700], startOfMeasurement=stamp)]))
                result = subprocess.run([sys.executable, str(script), str(source), "--country", "AU",
                                         "--timezone", "Australia/Sydney"], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("requires review", result.stderr)
                self.assertNotIn("COMMIT", result.stdout)

    def test_optional_co2_preserves_original_identity(self):
        snapshot, mapping = fixture()
        snapshot["records"][0]["measurement_values"].pop(0)
        row = prepare(snapshot, mapping)["records"][0]
        self.assertEqual(row["eventId"], SOURCE)
        self.assertNotIn("co2", row["measurements"])

    def test_exact_values_and_source_times_without_private_fields(self):
        snapshot, mapping = fixture()
        result = prepare(snapshot, mapping)
        record = result["records"][0]
        self.assertEqual(record["measurements"], {"co2":0,"temperature":-3.5,"humidity":0,"pm25":0})
        self.assertEqual(record["observedAt"], "2026-11-04T00:00:00Z")
        self.assertEqual(record["originalObservedAt"], "2026-11-04T11:00:00+11:00")
        self.assertEqual(record["sourceReceivedAt"], "2026-11-04T00:01:00Z")
        self.assertFalse(result["manifest"]["publishAuthorized"])
        self.assertFalse(result["manifest"]["completeSnapshot"])
        self.assertTrue(result["manifest"]["preparationOnly"])
        for private in ("PRIVATE-FIXTURE", "private.fixture", "private@fixture"):
            self.assertNotIn(private, json.dumps(result))

    def test_reordering_and_identical_retries_are_stable(self):
        snapshot, mapping = fixture()
        original = prepare(snapshot, mapping)["records"]
        duplicate = copy.deepcopy(snapshot["records"][0])
        duplicate["measurement_values"].reverse()
        snapshot["records"].append(duplicate)
        result = prepare(snapshot, mapping)
        self.assertEqual(result["records"], original)
        self.assertEqual(result["manifest"]["counts"]["duplicates"], 1)

    def test_conflicts_quarantine_every_occurrence_independent_of_order(self):
        snapshot, mapping = fixture()
        duplicate = copy.deepcopy(snapshot["records"][0])
        duplicate["measurement_values"][0]["value"] = 800
        snapshot["records"].append(duplicate)
        first = prepare(snapshot, mapping)
        snapshot["records"].reverse()
        second = prepare(snapshot, mapping)
        self.assertEqual(first["records"], [])
        self.assertEqual(first["quarantine"], second["quarantine"])
        self.assertEqual(first["manifest"]["counts"]["quarantined"], 2)

    def test_only_explicit_public_states_are_eligible(self):
        for status in ("pending", "private", "spam", "unknown", None):
            with self.subTest(status=status):
                snapshot, mapping = fixture()
                snapshot["records"][0]["status"] = status
                result = prepare(snapshot, mapping)
                self.assertEqual(result["records"], [])
                self.assertEqual(result["manifest"]["counts"]["excluded"], 1)

    def test_ambiguous_units_metrics_times_coordinates_and_parent_are_quarantined(self):
        cases = [
            (lambda row: row.update(timestamp="2026-11-04T00:00:00"), "timezone_required"),
            (lambda row: row.update(timestamp="2027-01-01T00:00:00Z"), "timestamp_after_snapshot"),
            (lambda row: row.update(latitude=151.2, longitude=-33.88), "invalid_numeric_value"),
            (lambda row: row.update(latitude=-34), "venue_coordinate_mismatch"),
            (lambda row: row["measurement_values"][0].update(value=True), "invalid_numeric_value"),
            (lambda row: row["measurement_values"][0].update(value=-1), "invalid_numeric_value"),
            (lambda row: row["measurement_values"][0].update(unit=None), "unverified_unit"),
            (lambda row: row["measurement_values"][1].update(unit="°F"), "unverified_unit"),
            (lambda row: row["measurement_values"].append(copy.deepcopy(row["measurement_values"][0])), "duplicate_measurement"),
            (lambda row: row["measurement_values"][0].update(measurement_id=SECOND), "measurement_parent_mismatch"),
            (lambda row: row["measurement_values"][0].update(type="pm10"), "unsupported_measurement"),
            (lambda row: row["measurement_values"][0].update(type=[]), "unsupported_measurement"),
            (lambda row: row["measurement_values"].clear(), "empty_measurements"),
        ]
        for change, expected in cases:
            with self.subTest(reason=expected):
                snapshot, mapping = fixture()
                change(snapshot["records"][0])
                result = prepare(snapshot, mapping)
                self.assertEqual(result["records"], [])
                self.assertEqual(result["quarantine"][0]["reason"], expected)

    def test_no_implicit_venue_or_organization_merging(self):
        snapshot, mapping = fixture()
        mapping["readings"] = []
        self.assertEqual(prepare(snapshot, mapping)["quarantine"][0]["reason"], "venue_mapping_required")
        snapshot, mapping = fixture()
        mapping["venues"][0]["orgId"] = OTHER_ORG
        self.assertEqual(prepare(snapshot, mapping)["quarantine"][0]["reason"], "organization_mapping_mismatch")

    def test_device_moves_preserve_explicit_event_venue_and_device_identity(self):
        snapshot, mapping = fixture()
        second = copy.deepcopy(snapshot["records"][0])
        second.update(id=SECOND,latitude=-34, timestamp="2026-11-04T00:30:00Z",created_at="2026-11-04T00:31:00Z")
        for metric in second["measurement_values"]:
            metric["measurement_id"] = SECOND
        snapshot["records"].append(second)
        mapping["venues"].append({**mapping["venues"][0], "id":OTHER_VENUE, "latitude":-34})
        mapping["readings"].append({"sourceId":SECOND,"venueId":OTHER_VENUE})
        records = prepare(snapshot, mapping)["records"]
        self.assertEqual([r["venueId"] for r in records], [VENUE, OTHER_VENUE])
        self.assertEqual(records[0]["deviceId"], records[1]["deviceId"])
        self.assertNotEqual(records[0]["eventId"], records[1]["eventId"])
        snapshot["records"].reverse()
        self.assertEqual(prepare(snapshot, mapping)["records"], records)

    def test_no_assumed_optional_values(self):
        snapshot, mapping = fixture()
        snapshot["records"][0]["measurement_values"] = snapshot["records"][0]["measurement_values"][:1]
        self.assertEqual(prepare(snapshot, mapping)["records"][0]["measurements"], {"co2":0})

    def test_every_input_occurrence_is_reconciled_in_a_mixed_batch(self):
        snapshot, mapping = fixture()
        original = snapshot["records"][0]
        pending = {**copy.deepcopy(original), "id": SECOND, "status": "pending"}
        conflict = {**copy.deepcopy(original), "id": OTHER_VENUE}
        changed = copy.deepcopy(conflict)
        changed["measurement_values"][0]["value"] = 1000
        unmapped = {**copy.deepcopy(original), "id": OTHER_ORG}
        snapshot["records"] = [original, copy.deepcopy(original), pending, None, conflict, changed, unmapped]
        result = prepare(snapshot, mapping)
        self.assertEqual(result["manifest"]["counts"], {
            "input": 7, "prepared": 1, "excluded": 1, "quarantined": 4, "duplicates": 1,
        })
        self.assertEqual(len(result["venues"]), 1)

    def test_source_and_permission_are_explicit(self):
        for key, value in (("sourceProject", "other"), ("permissionReference", ""), ("completeSnapshot", None), ("version", True)):
            snapshot, mapping = fixture()
            snapshot[key] = value
            with self.subTest(key=key), self.assertRaises(Rejected):
                prepare(snapshot, mapping)

    def test_cli_writes_restricted_checksum_files_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            snapshot, mapping = fixture()
            (root / "snapshot.json").write_text(json.dumps(snapshot))
            (root / "mapping.json").write_text(json.dumps(mapping))
            command = [sys.executable, str(Path(__file__).with_name("prepare.py")), "--snapshot",str(root/"snapshot.json"),"--mapping",str(root/"mapping.json"),"--output",str(root/"prepared")]
            completed = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(completed.returncode, 0, completed.stdout)
            self.assertNotIn("PRIVATE-FIXTURE", completed.stdout + completed.stderr)
            self.assertEqual(stat.S_IMODE((root/"prepared").stat().st_mode), 0o700)
            manifest = json.loads((root/"prepared/manifest.json").read_text())
            for name, checksum in manifest["files"].items():
                file = root/"prepared"/name
                self.assertEqual(stat.S_IMODE(file.stat().st_mode),0o600)
                self.assertEqual(hashlib.sha256(file.read_bytes()).hexdigest(),checksum)
            before = (root/"prepared/records.json").read_bytes()
            again = subprocess.run(command,capture_output=True,text=True)
            self.assertEqual(again.returncode,1)
            self.assertEqual((root/"prepared/records.json").read_bytes(),before)

    def test_cli_failure_never_echoes_private_input(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            (root/"source").write_text('{"PRIVATE-SECRET":INVALID}')
            (root/"mapping").write_text('{}')
            result=subprocess.run([sys.executable,str(Path(__file__).with_name("prepare.py")),"--snapshot",str(root/"source"),"--mapping",str(root/"mapping"),"--output",str(root/"out")],capture_output=True,text=True)
            self.assertEqual(result.returncode,1)
            self.assertNotIn("PRIVATE-SECRET",result.stdout+result.stderr)
            self.assertFalse((root/"out").exists())

    def test_ambiguous_json_keys_and_non_finite_numbers_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "input.json"
            for raw in ('{"status":"pending","status":"public"}', '{"value":NaN}', '{"value":Infinity}'):
                path.write_text(raw)
                with self.subTest(raw=raw), self.assertRaises(Rejected):
                    read_document(path)


if __name__ == "__main__":
    unittest.main()
