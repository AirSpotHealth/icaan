"""Dependency-free checks of export safety, reference closure and source preservation."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("schema_export", ROOT / "scripts/write-contract.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ExportTests(unittest.TestCase):
    def test_export_preserves_source_and_rejects_stale_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "contracts").mkdir()
            source = (ROOT / "contracts/openapi.json").read_bytes()
            path = root / "contracts/openapi.json"
            path.write_bytes(source)
            self.assertGreater(len(module.generate(root)), 10)
            self.assertEqual(path.read_bytes(), source)
            self.assertEqual(module.generate(root, check=True), [])
            exported = root / "contracts/measurement.schema.json"
            exported.write_text("{}")
            self.assertIn("contracts/measurement.schema.json", module.generate(root, check=True))
            self.assertEqual(exported.read_text(), "{}", "check must not repair files")
            self.assertEqual(path.read_bytes(), source)

    def test_recursive_and_transitive_references_stay_local(self):
        schemas = {"Root": {"type": "object", "properties": {"node": {"$ref": "#/components/schemas/Node"}}},
                   "Node": {"type": "array", "items": {"$ref": "#/components/schemas/Node"}},
                   "Unused": {"type": "string"}}
        result = module.standalone(schemas, "Root")
        self.assertEqual(set(result["$defs"]), {"Root", "Node"})
        self.assertEqual(result["$defs"]["Node"]["items"]["$ref"], "#/$defs/Node")
        self.assertEqual(schemas["Node"]["items"]["$ref"], "#/components/schemas/Node")

    def test_missing_or_remote_references_fail_without_writes(self):
        for ref in ["https://example.invalid/schema", "#/components/schemas/Missing"]:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                (root / "contracts").mkdir()
                (root / "contracts/openapi.json").write_text(json.dumps({"openapi": "3.1.0", "components": {"schemas": {"Event": {"$ref": ref}}}}))
                with self.assertRaises(ValueError):
                    module.generate(root)
                self.assertFalse((root / "contracts/measurement.schema.json").exists())

    def test_reference_shaped_data_and_property_names_are_not_schema_references(self):
        literal = {"$ref": "https://example.invalid/literal-data"}
        schemas = {"Root": {"type": "object", "properties": {
            "$ref": {"type": "string"},
            "actual": {"anyOf": [{"$ref": "#/components/schemas/Node"}, {"type": "null"}]},
        }, "examples": [literal], "default": literal, "const": literal},
            "Node": {"type": "string"}}
        result = module.standalone(schemas, "Root")
        root = result["$defs"]["Root"]
        self.assertEqual(set(result["$defs"]), {"Root", "Node"})
        self.assertEqual(root["properties"]["$ref"], {"type": "string"})
        self.assertEqual(root["properties"]["actual"]["anyOf"][0]["$ref"], "#/$defs/Node")
        self.assertEqual(root["examples"], [literal])
        self.assertEqual(root["default"], literal)
        self.assertEqual(root["const"], literal)

    def test_unknown_files_are_not_silently_deleted(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "contracts/schemas").mkdir(parents=True)
            (root / "contracts/openapi.json").write_bytes((ROOT / "contracts/openapi.json").read_bytes())
            unknown = root / "contracts/schemas/Operator.schema.json"
            unknown.write_text("{}")
            with self.assertRaises(ValueError):
                module.generate(root, check=True)
            self.assertEqual(unknown.read_text(), "{}")
            with self.assertRaises(ValueError):
                module.generate(root)
            self.assertFalse((root / "contracts/measurement.schema.json").exists())
            self.assertEqual(unknown.read_text(), "{}")

    def test_input_fields_follow_requiredness_and_refuse_unsupported_nullability(self):
        schemas = json.loads((ROOT / "contracts/openapi.json").read_text())["components"]["schemas"]
        schemas["Event"]["required"].remove("co2")
        generated = module.go_input_fields(schemas)
        self.assertRegex(generated, r'"co2":\s+false')
        schemas["Event"]["properties"]["co2"]["type"] = ["number", "null"]
        with self.assertRaisesRegex(ValueError, "nullable/union"):
            module.go_input_fields(schemas)


if __name__ == "__main__":
    unittest.main()
