"""Send an existing ICAAN device batch, preserving its bytes and IDs on retries.

Dry-run by default. Set ICAAN_API_URL and ICAAN_DEVICE_TOKEN, then pass --send
to deliver real readings. This example does not manufacture measurements or IDs.
"""
import argparse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException
import json
import os
from pathlib import Path
import random
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_BODY = 1 << 20
MAX_RESPONSE = 16384
RETRYABLE = {408, 429, 500, 502, 503, 504}


class UploadError(Exception):
    """A bounded, credential-free message suitable for a command-line user."""


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward a device credential to a redirect destination.
        return None


def endpoint(base):
    if any(char.isspace() for char in base):
        raise UploadError("ICAAN_API_URL is not a valid API origin.")
    try:
        url = urlsplit(base)
        port = url.port  # Also reject malformed/out-of-range ports.
    except ValueError as error:
        raise UploadError("ICAAN_API_URL is not a valid API origin.") from error
    local = url.hostname in {"localhost", "127.0.0.1", "::1"}
    if (not url.hostname or url.username is not None or url.password is not None
            or url.query or url.fragment or url.path not in {"", "/"}
            or (url.scheme != "https" and not (local and url.scheme == "http"))
            or port == 0):
        raise UploadError("Use an HTTPS API origin, or HTTP on loopback for local testing.")
    return base.rstrip("/") + "/api/v1/measurements/batches"


def reject_constant(value):
    raise ValueError(f"Non-JSON number: {value}")


def batch_bytes(path):
    with Path(path).open("rb") as source:
        body = source.read(MAX_BODY + 1)
    if not body or len(body) > MAX_BODY:
        raise UploadError("Batch file must contain at most 1 MiB of JSON.")
    try:
        batch = json.loads(body.decode("utf-8"), parse_constant=reject_constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise UploadError("Batch file must contain one valid JSON object.") from error
    events = batch.get("events") if isinstance(batch, dict) else None
    if not isinstance(events, list) or not 1 <= len(events) <= 500:
        raise UploadError("Batch must contain 1–500 events; see the generated Batch schema.")
    # Structural/range validation remains defined by the canonical schema and
    # service. Return the original bytes, never a reconstructed retry payload.
    return body, len(events)


def retry_delay(header, attempt, now=None):
    if header is None:
        return random.uniform(1, min(2 ** attempt, 30))
    try:
        if header.strip().isdigit():
            delay = float(header)
        else:
            when = parsedate_to_datetime(header)
            if when.tzinfo is None:
                raise ValueError("timezone required")
            delay = max(0, (when - (now or datetime.now(timezone.utc))).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return random.uniform(1, min(2 ** attempt, 30))
    if delay > 60:
        raise UploadError("Server requested a longer pause. Retain the batch and retry later.")
    return delay


def acknowledgement(raw, count):
    try:
        result = json.loads(raw)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise UploadError("Invalid acknowledgement; retain the batch for reconciliation.") from error
    keys = ("accepted", "duplicates", "revision")
    if isinstance(result, dict) and "skipped" in result:
        keys += ("skipped",)
    if (not isinstance(result, dict)
            or any(type(result.get(key)) is not int or result[key] < 0 for key in keys)
            or result["accepted"] + result["duplicates"] + result.get("skipped", 0) != count):
        raise UploadError("Incomplete acknowledgement; retain the batch for reconciliation.")
    return {key: result[key] for key in keys}


def upload(base, token, body, count, *, opener=None, sleep=time.sleep, attempts=5):
    url = endpoint(base)
    if not token or any(not 33 <= ord(char) <= 126 for char in token):
        raise UploadError("Set ICAAN_DEVICE_TOKEN to a valid device credential.")
    if not 1 <= attempts <= 5:
        raise UploadError("Use between one and five attempts.")
    transport = opener or build_opener(NoRedirects())
    for attempt in range(1, attempts + 1):
        request = Request(url, data=body, method="POST", headers={
            "Authorization": "Device " + token,
            "Content-Type": "application/json",
            "Accept": "application/json",
        })
        retry_after = None
        try:
            with transport.open(request, timeout=20) as response:
                if response.status != 200:
                    raise UploadError("Unexpected acknowledgement; retain the batch for reconciliation.")
                raw = response.read(MAX_RESPONSE + 1)
                if len(raw) > MAX_RESPONSE:
                    raise UploadError("Oversized acknowledgement; retain the batch for reconciliation.")
                return acknowledgement(raw, count)
        except HTTPError as error:
            retry_after = error.headers.get("Retry-After") if error.headers else None
            status = error.code
            error.close()
            if status not in RETRYABLE:
                raise UploadError(f"Upload rejected (HTTP {status}); retain the batch and resolve the error before retrying.") from None
        except (URLError, TimeoutError, ConnectionError, HTTPException):
            # The commit might have succeeded before the connection failed.
            # Only replay this exact payload; never assign replacement IDs.
            pass
        if attempt == attempts:
            raise UploadError("Delivery not confirmed. Retain this exact batch and retry later.")
        sleep(retry_delay(retry_after, attempt))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("batch", type=Path)
    parser.add_argument("--send", action="store_true", help="Send this file to ICAAN_API_URL using ICAAN_DEVICE_TOKEN")
    args = parser.parse_args()
    try:
        body, count = batch_bytes(args.batch)
        if not args.send:
            print(f"Dry run: {count} events, {len(body)} bytes. No network request made. Full schema/service validation not performed.")
            return
        result = upload(os.environ.get("ICAAN_API_URL", ""), os.environ.get("ICAAN_DEVICE_TOKEN", ""), body, count)
        print(json.dumps(result))
    except (UploadError, OSError) as error:
        # OSError may contain local paths, but never echo requests or credentials.
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
