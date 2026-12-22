import io
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch
from botocore.response import StreamingBody
import backup


class BackupTests(unittest.TestCase):
    def test_monthly_catchup(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(backup, "ROOT", Path(tmp)),
        ):
            now = datetime(2027, 1, 5)
            self.assertTrue(backup.monthly_due(now))
            (Path(tmp) / "verified-2027-01").touch()
            self.assertFalse(backup.monthly_due(now))
            self.assertTrue(backup.monthly_due(datetime(2027, 2, 1)))

    def test_upload_requires_exact_readback_and_encryption(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "source.dump"
            p.write_bytes(b"fixture")
            sha = backup.digest(p)
            for data, enc in [
                (b"corrupt", "AES256"),
                (b"fixture", ""),
                (b"fixture", "AES256"),
            ]:
                client = Mock()
                client.get_object.return_value = {
                    "Metadata": {"sha256": sha},
                    "Body": StreamingBody(io.BytesIO(data), len(data)),
                    "ServerSideEncryption": enc,
                }
                if data == b"fixture" and enc:
                    self.assertEqual(
                        backup.upload(client, "test", "key", p, sha).read_bytes(), data
                    )
                else:
                    with self.assertRaises(RuntimeError):
                        backup.upload(client, "test", "key", p, sha)

    def test_incomplete_catalog_rejected(self):
        with self.assertRaises(ValueError):
            backup.parse("app.venues|1|" + "a" * 64)

    def test_failed_restore_never_advances_success(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(backup, "ROOT", Path(tmp)),
            patch.dict("os.environ", {"BACKUP_BUCKET": "test"}),
            patch("backup.boto3.client"),
            patch("backup.capture", side_effect=lambda p: p.touch()),
            patch("backup.digest"),
            patch("backup.upload"),
            patch("backup.sp.run"),
            patch("backup.restore", side_effect=RuntimeError),
        ):
            with self.assertRaises(RuntimeError):
                backup.run(datetime(2027, 1, 5))
            self.assertEqual(list(Path(tmp).iterdir()), [])
