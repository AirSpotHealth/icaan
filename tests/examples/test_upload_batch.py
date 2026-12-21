"""Transport doubles only: no network, database or paid provider usage."""
from datetime import datetime, timezone
from email.message import Message
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from urllib.error import HTTPError, URLError

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("upload_example", ROOT / "examples/upload_batch.py")
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)


class Response(io.BytesIO):
    status = 200


class Transport:
    def __init__(self, outcomes):
        self.outcomes = iter(outcomes)
        self.requests = []

    def open(self, request, timeout):
        self.requests.append((request, timeout))
        result = next(self.outcomes)
        if isinstance(result, BaseException):
            raise result
        return Response(result)


def http_error(status, retry_after=None):
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return HTTPError("https://example.invalid", status, "Isolated fixture", headers, io.BytesIO())


class UploadTests(unittest.TestCase):
    def test_skipped_is_distinct_from_accepted_or_duplicate(self):
        raw = b'{"accepted":1,"skipped":2,"duplicates":1,"revision":12}'
        self.assertEqual(client.acknowledgement(raw,4)["skipped"],2)
        with self.assertRaises(client.UploadError):
            client.acknowledgement(raw,3)

    body = b'{ "events": [{"id":"same-id"}], "deviceId":"same-device" }\n'
    ack = b'{"accepted":0,"duplicates":1,"revision":12}'

    def test_retries_replay_exact_bytes_after_ambiguous_failure(self):
        transport = Transport([URLError("connection lost"), http_error(429, "3"), self.ack])
        pauses = []
        result = client.upload("https://example.invalid", "isolated-token", self.body, 1,
                               opener=transport, sleep=pauses.append)
        self.assertEqual(result, {"accepted": 0, "duplicates": 1, "revision": 12})
        self.assertEqual(len(transport.requests), 3)
        self.assertEqual(pauses[-1], 3)
        for request, timeout in transport.requests:
            self.assertIs(request.data, self.body)
            self.assertEqual(request.get_header("Authorization"), "Device isolated-token")
            self.assertEqual(request.method, "POST")
            self.assertEqual(timeout, 20)

    def test_retries_are_bounded_and_do_not_echo_credentials(self):
        transport = Transport([http_error(503)] * 5)
        pauses = []
        with self.assertRaises(client.UploadError) as error:
            client.upload("https://example.invalid", "private-test-credential", self.body, 1,
                          opener=transport, sleep=pauses.append)
        self.assertEqual(len(transport.requests), 5)
        self.assertEqual(len(pauses), 4)
        self.assertNotIn("private-test-credential", str(error.exception))
        self.assertIn("Retain this exact batch", str(error.exception))

    def test_invalid_conflict_auth_and_redirect_responses_do_not_retry(self):
        for status in [301, 302, 307, 308, 400, 401, 403, 409, 422]:
            with self.subTest(status=status):
                transport = Transport([http_error(status)])
                pauses = []
                with self.assertRaises(client.UploadError):
                    client.upload("https://example.invalid", "isolated-token", self.body, 1,
                                  opener=transport, sleep=pauses.append)
                self.assertEqual(len(transport.requests), 1)
                self.assertEqual(pauses, [])
        self.assertIsNone(client.NoRedirects().redirect_request(None, None, 302, "", {}, "https://elsewhere.invalid"))

    def test_server_pause_is_never_shortened(self):
        transport = Transport([http_error(429, "120")])
        pauses = []
        with self.assertRaises(client.UploadError):
            client.upload("https://example.invalid", "isolated-token", self.body, 1,
                          opener=transport, sleep=pauses.append)
        self.assertEqual(len(transport.requests), 1)
        self.assertEqual(pauses, [])
        now = datetime(2026, 11, 4, tzinfo=timezone.utc)
        self.assertEqual(client.retry_delay("Wed, 04 Nov 2026 00:00:30 GMT", 1, now), 30)
        self.assertEqual(client.retry_delay("Wed, 04 Nov 2026 00:00:00 GMT", 1, now), 0)

    def test_only_complete_bounded_acknowledgements_are_successful(self):
        for raw in [b"not json", b"[]", b'{"accepted":true,"duplicates":0,"revision":1}',
                    b'{"accepted":0,"duplicates":0,"revision":1}',
                    b'{"accepted":1,"duplicates":0}', b" " * (client.MAX_RESPONSE + 1)]:
            with self.subTest(raw=raw[:80]):
                transport = Transport([raw])
                with self.assertRaises(client.UploadError):
                    client.upload("https://example.invalid", "isolated-token", self.body, 1, opener=transport)

    def test_origin_restrictions_run_before_transport(self):
        for base in ["", "http://example.invalid", "https://user:password@example.invalid",
                     "https://example.invalid/path", "https://example.invalid?x=1",
                     "https://example.invalid#fragment", "https://example.invalid:99999",
                     "https://example.invalid\n", "http://localhost.evil.invalid"]:
            with self.subTest(base=base), self.assertRaises(client.UploadError):
                client.endpoint(base)
        for base in ["https://example.invalid", "http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]:
            self.assertTrue(client.endpoint(base).endswith("/api/v1/measurements/batches"))

    def test_input_is_bounded_and_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "batch.json"
            path.write_bytes(self.body)
            self.assertEqual(client.batch_bytes(path), (self.body, 1))
            for invalid in [b"", b"{}", b"[]", b'{"events":[]}', b'{"events":[NaN]}',
                            b'{"events":[{}]} trailing', b" " * (client.MAX_BODY + 1),
                            json.dumps({"events": [{}] * 501}).encode()]:
                path.write_bytes(invalid)
                with self.assertRaises(client.UploadError):
                    client.batch_bytes(path)


if __name__ == "__main__":
    unittest.main()
