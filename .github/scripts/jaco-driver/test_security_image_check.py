"""Local unit tests for the CI scanner, without Docker or external requests."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("check", Path(__file__).with_name("security-image-check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def mount(args, destination):
    source = next(value for value in args if value.endswith(",dst=" + destination))
    return Path(source.split("src=")[1].split(",dst=")[0])


class ImageScanTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.private = Path(temp.name) / "private"
        self.artifacts = Path(temp.name) / "public"
        self.private.mkdir()
        self.artifacts.mkdir()
        self.summary = {}
        self.db_failures = []
        self.containers = []
        self.log = io.StringIO()
        self.db_complete = True
        self.result = {"Packages": [
            {"Name": name, "Version": version}
            for name, version in check.VERSIONS["frontend"].items()
        ]}

    def run_docker(self, args, **kwargs):
        self.assertEqual(args[0], "docker")
        if args[1] == "save":
            Path(args[args.index("--output") + 1]).write_bytes(b"fixture")
        elif args[1] == "run":
            self.containers.append(args)
            self.assertIn(check.TRIVY, args)
            self.assertIn("--no-progress", args)
            if "--download-db-only" in args:
                self.assertEqual(args.count("--mount"), 1)
                self.assertNotIn("--input", args)
                db = mount(args, "/cache") / "db"
                db.mkdir()
                (db / "trivy.db").write_bytes(b"fixture")
                if self.db_failures:
                    return subprocess.CompletedProcess(args, 1, b"", self.db_failures.pop(0))
                if self.db_complete:
                    (db / "metadata.json").write_bytes(b"{}")
            else:
                self.assertEqual(args[args.index("--network") + 1], "none")
                for flag in ("--skip-db-update", "--offline-scan", "--list-all-pkgs", "--input"):
                    self.assertIn(flag, args)
                self.assertTrue((mount(args, "/cache") / "db/metadata.json").is_file())
                report = {"SchemaVersion": 2, "Results": [self.result]}
                (mount(args, "/out") / "trivy-private.json").write_text(json.dumps(report))
        else:
            self.assertEqual(args[1:], ["pull", check.TRIVY])
        return subprocess.CompletedProcess(args, 0, b"", b"")

    def scan(self):
        with patch.object(subprocess, "run", self.run_docker), patch.object(check.time, "sleep"), redirect_stdout(self.log):
            check.scan("frontend", self.summary, self.private, self.artifacts)

    def test_isolates_failed_downloads_and_scans_only_once(self):
        self.db_failures = [b"private-text: i/o timeout", b"429 Too Many Requests"]
        self.scan()
        self.assertEqual(len(self.containers), 4)
        sources = [args[args.index("--db-repository") + 1] for args in self.containers[:-1]]
        self.assertEqual(sources, [source for _, source in check.DB_SOURCES])
        self.assertEqual(len({mount(args, "/cache") for args in self.containers}), 3)
        self.assertNotIn("private-text", self.log.getvalue() + json.dumps(self.summary))
        self.assertEqual(self.summary["scan"], "targeted_fixes_passed")

    def test_no_report_when_all_sources_fail(self):
        self.db_failures = [b"context deadline exceeded"] * len(check.DB_SOURCES)
        with self.assertRaises(check.Stop) as caught:
            self.scan()
        diagnostic = caught.exception.diagnostic
        self.assertEqual(diagnostic["action"], "scanner_db")
        self.assertEqual(diagnostic["attempt"], len(check.DB_SOURCES))
        self.assertEqual(len(self.containers), len(check.DB_SOURCES))
        self.assertFalse((self.artifacts / "trivy.json").exists())

    def test_certificate_error_stops_immediately_without_raw_diagnostics(self):
        self.db_failures = [b"failed to download vulnerability db: x509: private-text"]
        with self.assertRaises(check.Stop) as caught:
            self.scan()
        self.assertEqual(caught.exception.diagnostic["classification"], "tls_certificate")
        self.assertNotIn("private-text", json.dumps(caught.exception.diagnostic))
        self.assertEqual(len(self.containers), 1)

    def test_incomplete_db_prevents_scan(self):
        self.db_complete = False
        with self.assertRaisesRegex(check.Stop, "SCANNER_DB_INCOMPLETE"):
            self.scan()
        self.assertEqual(len(self.containers), 1)

    def test_missing_package_and_remaining_advisory_still_fail(self):
        self.result["Vulnerabilities"] = [{
            "VulnerabilityID": "CVE-2026-85091", "Severity": "HIGH",
            "PkgName": "zlib", "InstalledVersion": "1.4-r0",
        }]
        with self.assertRaisesRegex(check.Stop, "TARGET_ADVISORY_STILL_REPORTED"):
            self.scan()
        self.result["Packages"].pop()
        with self.assertRaisesRegex(check.Stop, "TARGET_PACKAGE_INVENTORY_INCOMPLETE"):
            self.scan()


if __name__ == "__main__":
    unittest.main()
