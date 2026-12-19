"""Keep the published HTTP operation inventory aligned with the Go service."""
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ContractTests(unittest.TestCase):
    def test_public_operation_coverage(self):
        source = (ROOT / "services/api/internal/httpapi/server.go").read_text()
        registered = set(re.findall(r'HandleFunc\("([A-Z]+) ([^"]+)"', source))
        spec = json.loads((ROOT / "contracts/openapi.json").read_text())
        self.assertTrue(spec["openapi"].startswith("3.1."))
        documented = {(verb.upper(), path) for path, ops in spec["paths"].items() for verb in ops}
        self.assertTrue(registered)
        self.assertEqual(registered, documented)
        for verb, path in registered:
            op = spec["paths"][path][verb.lower()]
            if verb == "POST" and not path.endswith("/revoke"):
                self.assertIn("requestBody", op, path)
            if path != "/api/v1/live":
                self.assertTrue(any(code.startswith("2") and "content" in response
                                    for code, response in op["responses"].items()), path)
