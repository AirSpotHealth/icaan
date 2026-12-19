import sys
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import release


class ReleaseChecks(unittest.TestCase):
    tag = "v0.1.0"
    run_info = dict(head_sha="abcd", head_branch="main", event="push",
                    status="completed", conclusion="success", html_url="https://example.org/ci")
    entry = "## [0.1.0](https://github.com/AirSpotHealth/icaan/releases/tag/v0.1.0) — 2026-12-19\n\nFirst release"

    def test_version_and_changelog(self):
        self.assertEqual(release.notes_for(self.tag, self.entry + "\n## Earlier\n..."), "First release")
        for tag in ["0.1.0", "v0.01.0", "v0.2.0", "v0.1.0; echo"]:
            with self.assertRaises(ValueError):
                release.notes_for(tag, self.entry)
        with self.assertRaises(ValueError):
            release.notes_for(self.tag, self.entry + "\n" + self.entry)

    def test_commit_gate(self):
        self.assertEqual(release.successful_run([self.run_info], "abcd"), self.run_info["html_url"])
        for change in [dict(head_branch="dev"), dict(event="pull_request"),
                       dict(status="in_progress"), dict(conclusion="failure"), dict(head_sha="other")]:
            with self.assertRaises(ValueError):
                release.successful_run([{**self.run_info, **change}], "abcd")

    def test_newer_failed_run_blocks_publish(self):
        with self.assertRaises(ValueError):
            release.successful_run([{**self.run_info, "conclusion": "failure"}, self.run_info], "abcd")

    def test_preview_and_publish(self):
        for publish in (False, True):
            with patch.object(release, 'run', side_effect=["abcd", "", self.entry, "published"]) as cmd, \
                    patch.object(release, 'api', side_effect=[{"sha": "abcd"}, {"workflow_runs": [self.run_info]}, [], []]), \
                    patch.object(release.subprocess, 'check_output', return_value=b'{}'), \
                    patch.object(sys, 'argv', ['release.py', self.tag] + (['--publish'] if publish else [])), \
                    patch('builtins.print'):
                release.main()
                self.assertEqual(cmd.call_count, 4 if publish else 3)
                if publish:
                    args = cmd.call_args.args
                    self.assertEqual(args[:4], ("gh", "release", "create", self.tag))
                    self.assertEqual(args[args.index("--target") + 1], "abcd")
                    self.assertEqual(args[args.index("--repo") + 1], "AirSpotHealth/icaan")
