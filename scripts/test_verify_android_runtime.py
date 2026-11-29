"""Integrity receipt regressions; no Android, model credentials or network needed."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_android_runtime as builder
from test_build_android_runtime import make_runtime_zip, valid_manifest
import verify_android_runtime as verifier


class RuntimeVerificationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / "artifacts"
        self.root.mkdir()
        self.host, self.phone = self.base / "host", self.base / "phone.mjs"
        self.host.write_bytes(b"host")
        self.phone.write_bytes(b"export {};\n")
        bundle = self.root / builder.RUNTIME_ZIP_NAME
        make_runtime_zip(bundle)
        manifest = valid_manifest(sha256=verifier.file_info(bundle)["sha256"], size=bundle.stat().st_size)
        data = json.dumps(manifest)
        (self.root / "runtime.json").write_text(data)
        for name in ("runtime-build-info.json", "runtime-sources.json", "LICENSES.md"):
            (self.root / name).write_text("fixture")
        with zipfile.ZipFile(self.root / builder.APK_NAME, "w") as archive:
            archive.writestr("assets/runtime.json", data)
        builder.write_apk_checksums(self.root / builder.APK_NAME)
        entries = [f"{verifier.file_info(self.root / name)['sha256']}  {name}\n" for name in sorted(verifier.ROOT_ARTIFACTS)]
        (self.root / "SHA256SUMS").write_text("".join(entries))

    def test_receipt_separates_integrity_from_unrun_device_acceptance(self):
        result = verifier.verify(self.root, self.host, self.phone)
        self.assertTrue(result["artifactIntegrityPassed"])
        self.assertEqual(result["checksumEntries"], 6)
        self.assertEqual(result["androidInstrumentation"]["status"], "not_run")
        self.assertEqual(result["arm64Acceptance"], "not_run")
        self.assertEqual(result["userApprovedPhoneAction"], "not_run")

    def test_device_report_requires_matching_apk_and_report_binding(self):
        report = self.base / "instrumentation.txt"
        report.write_text("PIDECK_RUNTIME_TESTS_PASSED=8\nINSTRUMENTATION_CODE: -1\n")
        result = verifier.verify(self.root, self.host, self.phone, device_report=report)
        self.assertEqual(result["androidInstrumentation"]["status"], "unbound")
        test_apk = self.base / "PiDeck-Runtime-instrumentation.apk"
        test_apk.write_bytes(b"tested-code")
        binding = {"version": 1, "expectedChecks": 8,
                   "runtimeApkSha256": verifier.file_info(self.root / builder.APK_NAME)["sha256"],
                   "testApkSha256": verifier.file_info(test_apk)["sha256"],
                   "reportSha256": verifier.file_info(report)["sha256"]}
        report.with_suffix(".json").write_text(json.dumps(binding))
        result = verifier.verify(self.root, self.host, self.phone, device_report=report)
        self.assertEqual(result["androidInstrumentation"]["status"], "passed")
        test_apk.write_bytes(b"changed-tests-not-run")
        result = verifier.verify(self.root, self.host, self.phone, device_report=report)
        self.assertEqual(result["androidInstrumentation"]["status"], "stale")

    def test_phone_ui_binding_stays_separate_from_arm64_acceptance(self):
        report = self.base / "phone-ui.txt"
        report.write_text("PIDECK_PHONE_UI_TESTS_PASSED=7\nINSTRUMENTATION_CODE: -1\n")
        test_apk = self.base / "PiDeck-Runtime-phone-ui.apk"
        test_apk.write_bytes(b"phone-ui-tested-code")
        binding = {"version": 1, "expectedChecks": 7,
                   "runtimeApkSha256": verifier.file_info(self.root / builder.APK_NAME)["sha256"],
                   "testApkSha256": verifier.file_info(test_apk)["sha256"],
                   "reportSha256": verifier.file_info(report)["sha256"]}
        report.with_suffix(".json").write_text(json.dumps(binding))
        result = verifier.verify(self.root, self.host, self.phone, phone_ui_report=report)
        self.assertEqual(result["androidPhoneUi"]["status"], "passed")
        self.assertEqual(result["androidInstrumentation"]["status"], "not_run")
        self.assertEqual(result["arm64Acceptance"], "not_run")
        self.assertEqual(result["userApprovedPhoneAction"], "not_run")
        report.write_text("PIDECK_PHONE_UI_TESTS_PASSED=70\nINSTRUMENTATION_CODE: -1\n")
        binding["reportSha256"] = verifier.file_info(report)["sha256"]
        report.with_suffix(".json").write_text(json.dumps(binding))
        self.assertEqual(verifier.verify(self.root, self.host, self.phone, phone_ui_report=report)["androidPhoneUi"]["status"], "failed")
        test_apk.write_bytes(b"modified-ui-tests")
        self.assertEqual(verifier.verify(self.root, self.host, self.phone, phone_ui_report=report)["androidPhoneUi"]["status"], "stale")

    def test_changed_artifact_is_rejected(self):
        (self.root / "LICENSES.md").write_text("changed")
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            verifier.verify(self.root, self.host, self.phone)

    def test_checksum_cannot_read_outside_artifact_directory(self):
        outside = self.base / "outside"
        outside.write_bytes(b"outside")
        with (self.root / "SHA256SUMS").open("a") as stream:
            stream.write(verifier.file_info(outside)["sha256"] + "  ../outside\n")
        with self.assertRaises((ValueError, builder.BuildError)):
            verifier.verify(self.root, self.host, self.phone)

    def test_stale_host_is_rejected_even_with_consistent_published_hashes(self):
        self.host.write_bytes(b"newly-fixed-host")
        with self.assertRaisesRegex(ValueError, "packaged host differs"):
            verifier.verify(self.root, self.host, self.phone)


if __name__ == "__main__":
    unittest.main()
