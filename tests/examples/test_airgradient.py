import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "examples"))
import airgradient as bridge


class Monitor(unittest.TestCase):
    def test_raw_measurements(self):
        self.assertEqual(bridge.readings(dict(rco2=447, atmp=-1, atmpCompensated=12, rhum=0,
                                              pm02=0, pm003Count=442, serialno="private")),
                         dict(co2=447, temperature=-1, humidity=0, pm25=0))
        self.assertEqual(bridge.readings(dict(rco2=447, rhum=None, pm02=-1)), {"co2": 447})

    def test_missing_or_invalid_data(self):
        for value in [None, -1, 0, True, "710", float("nan"), float("inf"), 100001]:
            with self.assertRaises(ValueError):
                bridge.readings({"rco2": value})
        for extra in [dict(atmp=-999), dict(pm02=-2), dict(rhum=101)]:
            with self.assertRaises(ValueError):
                bridge.readings(dict(rco2=608, **extra))

    def test_local_only(self):
        for value in ["http://airgradient_01.local", "http://192.168.1.2", "http://10.1.1.5"]:
            self.assertEqual(bridge.sensor_url(value), value + "/measures/current")
        for value in ["http://example.org", "http://169.254.169.254", "http://192.168.1.2/foo",
                      "http://user@device.local", "http://127.0.0.1", "https://sensor.local"]:
            with self.assertRaises(ValueError):
                bridge.sensor_url(value)
        with self.assertRaises(bridge.UploadError):
            bridge.deliver(bridge.DEMO, "https://example.org", str(uuid4()), "unused", None)

    def test_retry_after_restart(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(bridge, "poll", return_value={"rco2": 532}) as read, patch.object(bridge, "upload") as send:
            device = str(uuid4())
            args = bridge.DEMO, bridge.DEMO, device, "private-token", Path(folder)
            send.side_effect = [bridge.UploadError("offline"), {"duplicates": 1}]
            with self.assertRaises(bridge.UploadError):
                bridge.deliver(*args)
            saved = Path(folder) / (device + ".json")
            self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
            self.assertNotIn("private-token", saved.read_text())
            with self.assertRaises(bridge.UploadError):
                bridge.deliver("http://other.local", "https://example.org", *args[2:])
            self.assertEqual(bridge.deliver(*args), {"duplicates": 1})
            self.assertFalse(saved.exists())
            read.assert_called_once()
            body = send.call_args_list[0].args[2]
            self.assertEqual(body, send.call_args_list[1].args[2])
            self.assertEqual(json.loads(body)["events"][0]["co2"], 532)
