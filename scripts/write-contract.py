"""Derive standalone JSON Schemas from maintained OpenAPI; never rewrite it.

`--check` is read-only and fails if generated schema files are missing/stale.
Only local component references are supported, so generation never fetches URLs.
"""
import argparse
import copy
import json
from pathlib import Path

DRAFT = "https://json-schema.org/draft/2020-12/schema"
PREFIX = "#/components/schemas/"
SINGLE_SCHEMAS = ("additionalProperties", "unevaluatedProperties", "propertyNames",
                  "items", "contains", "unevaluatedItems", "not", "if", "then", "else", "contentSchema")
SCHEMA_ARRAYS = ("allOf", "anyOf", "oneOf", "prefixItems")
SCHEMA_MAPS = ("properties", "patternProperties", "dependentSchemas", "$defs")
INPUT_OBJECTS = {"Contribution": "contributionFields", "Batch": "batchInputFields", "Event": "eventInputFields",
                 "GuestInput": "guestInputFields", "SubmissionInput": "submissionInputFields",
                 "ReportInput": "reportInputFields", "CheckReport": "checkReportFields",
                 "SensorAssignment": "sensorAssignmentFields"}


def go_input_fields(schemas):
    lines = ["// Code generated from contracts/openapi.json; DO NOT EDIT.",
             "package httpapi", ""]
    for name, variable in INPUT_OBJECTS.items():
        schema = schemas[name]
        properties = schema["properties"]
        required = set(schema["required"])
        if schema.get("type") != "object" or schema.get("additionalProperties") is not False or not required <= properties.keys():
            raise ValueError(f"Input field generation requires a closed object: {name}")
        for field, value in properties.items():
            kind = value.get("type")
            if not isinstance(kind, str) or kind not in {"array", "boolean", "integer", "number", "object", "string"}:
                raise ValueError(f"Extend the input decoder before adding nullable/union input fields: {name}.{field}")
        lines.append(f"var {variable} = objectFields{{")
        width = max(len(json.dumps(field)) + 1 for field in properties)
        for field in sorted(properties):
            label = json.dumps(field) + ":"
            lines.append(f"\t{label:<{width}} {str(field in required).lower()},")
        lines.extend(["}", ""])
    return "\n".join(lines)


def schema_children(schema):
    """Visit schema-valued keywords only; examples/defaults/const are data."""
    if not isinstance(schema, dict):
        return
    for key in SINGLE_SCHEMAS:
        if key in schema:
            yield (key,), schema[key]
    for key in SCHEMA_ARRAYS:
        for index, child in enumerate(schema.get(key, [])):
            yield (key, index), child
    for key in SCHEMA_MAPS:
        for name, child in schema.get(key, {}).items():
            yield (key, name), child


def references(value):
    if isinstance(value, dict):
        if "$ref" in value:
            ref = value["$ref"]
            if not isinstance(ref, str) or not ref.startswith(PREFIX):
                raise ValueError(f"Unsupported schema reference: {ref!r}")
            yield ref[len(PREFIX):]
    for _, child in schema_children(value):
        yield from references(child)


def local_references(value):
    result = copy.deepcopy(value)
    if isinstance(value, dict):
        if "$ref" in value:
            result["$ref"] = "#/$defs/" + value["$ref"][len(PREFIX):]
        for path, child in schema_children(value):
            target = result
            for key in path[:-1]:
                target = target[key]
            target[path[-1]] = local_references(child)
    return result


def standalone(schemas, name):
    # Traverse references rather than inlining: recursive schemas stay finite.
    pending, seen = [name], set()
    while pending:
        current = pending.pop()
        if current in seen:
            continue
        if current not in schemas:
            raise ValueError(f"Missing schema component: {current}")
        seen.add(current)
        pending.extend(references(schemas[current]))
    return {
        "$schema": DRAFT,
        "$comment": "Generated from contracts/openapi.json; edit the source and run pnpm generate.",
        "$ref": f"#/$defs/{name}",
        "$defs": {key: local_references(schemas[key]) for key in sorted(seen)},
    }


def expected_files(root):
    doc = json.loads((root / "contracts/openapi.json").read_text())
    if not doc.get("openapi", "").startswith("3.1."):
        raise ValueError("JSON Schema export requires OpenAPI 3.1")
    schemas = doc["components"]["schemas"]
    output = {}
    for name in sorted(schemas):
        if not name.isascii() or not name.isidentifier():
            raise ValueError(f"Unsafe schema component name: {name!r}")
        path = "contracts/measurement.schema.json" if name == "Event" else f"contracts/schemas/{name}.schema.json"
        output[path] = json.dumps(standalone(schemas, name), indent=2, ensure_ascii=False) + "\n"
    output["services/api/internal/httpapi/input_fields.generated.go"] = go_input_fields(schemas)
    return output


def generate(root, check=False):
    expected = expected_files(root)  # Validate all references before any writes.
    # Refuse ambiguous output before writing any file. Never silently delete
    # old/operator-owned schemas as part of a routine regeneration.
    extra = sorted(str(path.relative_to(root)) for path in (root / "contracts/schemas").glob("*.schema.json")
                   if str(path.relative_to(root)) not in expected)
    if extra:
        raise ValueError("Unrecognised generated schema files require review: " + ", ".join(extra))
    stale = []
    for relative, content in expected.items():
        target = root / relative
        if target.exists() and target.read_text() == content:
            continue
        stale.append(relative)
        if not check:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content)
    return stale


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    try:
        stale = generate(root, args.check)
    except (ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")
    if args.check and stale:
        parser.exit(1, "Stale schema exports: " + ", ".join(stale) + "\n")
    print("Standalone schemas are current." if args.check else f"Updated {len(stale)} schema exports; OpenAPI source unchanged.")


if __name__ == "__main__":
    main()
