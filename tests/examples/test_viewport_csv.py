import csv
import io
import unittest
from examples.viewport_csv import export


class ExportTests(unittest.TestCase):
    def test_keep_zero_skip_missing_and_omit_private_fields(self):
        point = {"id": "example", "observedAt": "2026-12-18T11:25:00Z", "co2": 700, "notes": "private"}
        output = io.StringIO()
        export({"truncated": False, "points": [point, dict(point, value=0)]}, "humidity", output)
        self.assertEqual(list(csv.reader(io.StringIO(output.getvalue()))),
                         [["venue_id", "observed_at", "humidity_percent"], ["example", point["observedAt"], "0"]])

    def test_particle_export_skips_co2_only_and_keeps_measured_zero(self):
        at = "2026-12-18T11:25:00Z"
        points = [
            {"id": "co2-only", "observedAt": at, "co2": 700},
            {"id": "missing", "observedAt": at, "value": None},
            {"id": "measured", "observedAt": at, "value": 0},
            {"id": "fractional", "observedAt": at, "value": 2.5},
        ]
        out = io.StringIO()
        export({"truncated": False, "points": points}, "pm25", out)
        self.assertEqual(list(csv.reader(io.StringIO(out.getvalue()))), [
            ["venue_id", "observed_at", "pm25_ug_m3"],
            ["measured", at, "0"],
            ["fractional", at, "2.5"],
        ])

    def test_truncated_result_cannot_look_complete(self):
        with self.assertRaises(ValueError):
            export({"truncated": True, "points": []}, "co2", io.StringIO())
