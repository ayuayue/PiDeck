#!/usr/bin/env python3
"""Focused tests for the Android runtime APK builder and bundle path contracts."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import build_android_runtime as builder  # noqa: E402


def valid_manifest(**changes):
    value = {
        "version": 1,
        "release": "test-release",
        "url": "https://runtime.invalid/PiDeck-Runtime-linux-arm64.zip",
        "sha256": "a" * 64,
        "size": 1,
    }
    value.update(changes)
    return value


def make_runtime_zip(path: Path, links=None):
    required = {
        "bin/proot": b"proot",
        "rootfs/bin/bash": b"bash",
        "rootfs/opt/pideck/install.sh": b"#!/bin/sh\n",
        "rootfs/opt/pideck/pideck-mobile-host": b"host",
        "rootfs/opt/pideck/node/bin/node": b"node",
        "rootfs/opt/pideck/phone.mjs": b"export {};\n",
    }
    executable = [
        "bin/proot",
        "rootfs/bin/bash",
        "rootfs/opt/pideck/pideck-mobile-host",
        "rootfs/opt/pideck/node/bin/node",
    ]
    manifest = links or {"version": 1, "symlinks": [], "executables": executable}
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in required.items():
            archive.writestr(name, content)
        archive.writestr("runtime-links.json", json.dumps(manifest))


class RuntimeBuilderTests(unittest.TestCase):
    def test_manifest_schema_and_android_arm64_archive_contract(self):
        result = builder.validate_manifest(json.dumps(valid_manifest()).encode())
        self.assertEqual(result["version"], 1)
        self.assertEqual(result["url"].rsplit("/", 1)[-1], builder.RUNTIME_ZIP_NAME)
        self.assertEqual(result["sha256"], "a" * 64)

    def test_manifest_rejects_http_fake_name_and_invalid_boundaries(self):
        invalid = [
            valid_manifest(version=True),
            valid_manifest(url="http://runtime.invalid/PiDeck-Runtime-linux-arm64.zip"),
            valid_manifest(url="https://runtime.invalid/other.zip"),
            valid_manifest(url="https://user:secret@runtime.invalid/PiDeck-Runtime-linux-arm64.zip"),
            valid_manifest(sha256="not-a-hash"),
            valid_manifest(size=True),
            valid_manifest(size=0),
            valid_manifest(size=builder.MAX_DOWNLOAD_BYTES + 1),
            valid_manifest(release="  "),
        ]
        for manifest in invalid:
            with self.subTest(manifest=manifest), self.assertRaises(builder.BuildError):
                builder.validate_manifest(json.dumps(manifest).encode())

    def test_manifest_size_limit_and_json_input(self):
        with self.assertRaises(builder.BuildError):
            builder.validate_manifest(b" " * (builder.MAX_MANIFEST_BYTES + 1))
        with self.assertRaises(builder.BuildError):
            builder.validate_manifest(b"[]")

    def test_runtime_zip_accepts_only_required_regular_payload_and_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "runtime.zip"
            make_runtime_zip(archive)
            checked = builder.validate_runtime_archive(archive)
            self.assertEqual(checked["version"], 1)

    def test_archive_accepts_bounded_termux_license_links(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "runtime.zip"
            make_runtime_zip(path)
            with zipfile.ZipFile(path) as archive:
                metadata = json.loads(archive.read("runtime-links.json"))
                contents = {item.filename: archive.read(item) for item in archive.infolist()}
            metadata["symlinks"] = [{"path": "share/doc/proot/copyright", "target": "../../LICENSES/GPL-2.0.txt"}]
            contents["runtime-links.json"] = json.dumps(metadata).encode()
            contents["share/LICENSES/GPL-2.0.txt"] = b"license"
            with zipfile.ZipFile(path, "w") as archive:
                for name, value in contents.items():
                    archive.writestr(name, value)
            builder.validate_runtime_archive(path)
            metadata["symlinks"][0]["target"] = "../../../outside"
            contents["runtime-links.json"] = json.dumps(metadata).encode()
            with zipfile.ZipFile(path, "w") as archive:
                for name, value in contents.items():
                    archive.writestr(name, value)
            with self.assertRaises(builder.BuildError):
                builder.validate_runtime_archive(path)

    def test_archive_paths_reject_zip_slip_drive_and_windows_separators(self):
        for name in ("../escape", "rootfs/../../escape", "/absolute", "C:/escape", "rootfs\\escape", "rootfs//empty", "rootfs/./dot"):
            with self.subTest(name=name), self.assertRaises(builder.BuildError):
                builder.validate_archive_path(name)

    def test_archive_rejects_duplicate_paths_and_zip_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "bad.zip"
            make_runtime_zip(archive)
            with zipfile.ZipFile(archive, "a") as zf:
                zf.writestr("rootfs/opt/pideck/install.sh", b"duplicate")
            with self.assertRaises(builder.BuildError):
                builder.validate_runtime_archive(archive)

            symlink_zip = Path(temp) / "symlink.zip"
            make_runtime_zip(symlink_zip)
            with zipfile.ZipFile(symlink_zip, "a") as zf:
                info = zipfile.ZipInfo("rootfs/escape")
                info.create_system = 3
                info.external_attr = (0o120777 << 16)
                zf.writestr(info, b"../../outside")
            with self.assertRaises(builder.BuildError):
                builder.validate_runtime_archive(symlink_zip)

    def test_links_reject_staging_escape_duplicates_and_non_rootfs_absolute(self):
        cases = [
            [{"path": "rootfs/escape", "target": "../../../../outside"}],
            [{"path": "rootfs/a", "target": "inside"}, {"path": "rootfs/a", "target": "other"}],
            [{"path": "lib/absolute", "target": "/system/lib.so"}],
            [{"path": "rootfs/../escape", "target": "inside"}],
        ]
        with tempfile.TemporaryDirectory() as temp:
            for symlinks in cases:
                archive = Path(temp) / "runtime.zip"
                links = {"version": 1, "symlinks": symlinks, "executables": [
                    "rootfs/bin/bash", "rootfs/opt/pideck/pideck-mobile-host", "rootfs/opt/pideck/node/bin/node"]}
                make_runtime_zip(archive, links)
                with self.subTest(symlinks=symlinks), self.assertRaises(builder.BuildError):
                    builder.validate_runtime_archive(archive)

    def test_archive_requires_shell_host_node_and_executable_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "runtime.zip"
            links = {"version": 1, "symlinks": [], "executables": ["rootfs/bin/bash"]}
            make_runtime_zip(archive, links)
            with self.assertRaises(builder.BuildError):
                builder.validate_runtime_archive(archive)

    def test_apk_checksum_refresh_preserves_bundle_entries(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            apk = root / builder.APK_NAME
            apk.write_bytes(b"new-signed-apk")
            bundle_entry = "a" * 64 + "  " + builder.RUNTIME_ZIP_NAME + "\n"
            (root / "SHA256SUMS").write_text(bundle_entry + "0" * 64 + "  " + apk.name + "\n")
            builder.write_apk_checksums(apk)
            digest = hashlib.sha256(apk.read_bytes()).hexdigest()
            sums = (root / "SHA256SUMS").read_text()
            self.assertIn(bundle_entry, sums)
            self.assertEqual(sums.count("  " + apk.name + "\n"), 1)
            self.assertIn(digest + "  " + apk.name + "\n", sums)
            self.assertEqual(apk.with_suffix(".apk.sha256").read_text(), digest + "  " + apk.name + "\n")

    def test_builder_checks_adjacent_bundle_before_sdk_tools(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / builder.RUNTIME_ZIP_NAME
            make_runtime_zip(archive)
            manifest = root / "runtime.json"
            manifest.write_text(json.dumps(valid_manifest(size=archive.stat().st_size)), encoding="utf-8")
            with self.assertRaisesRegex(builder.BuildError, "does not match"):
                builder.build_apk(manifest, root / "no-sdk", root / "no-jdk", root / "test.apk")

    def test_default_output_matches_bundle_agent_apk_name(self):
        output = builder.default_output(Path("/work/pideck"))
        self.assertEqual(output.name, "PiDeck-Runtime-android-arm64.apk")
        self.assertEqual(output.parent.name, "dist")

    def test_javac_compiles_sources_when_a_jdk_is_available(self):
        java_home = Path(os.environ.get("JAVA_HOME", "")) if os.environ.get("JAVA_HOME") else None
        javac = (java_home / "bin" / ("javac.exe" if os.name == "nt" else "javac")) if java_home else None
        if not javac or not javac.is_file():
            found = shutil.which("javac")
            javac = Path(found) if found else None
        android_jar = Path(os.environ.get("ANDROID_SDK_ROOT", "")) / "platforms/android-36/android.jar"
        if not android_jar.is_file():
            android_jar = Path("C:/Users/14012/AppData/Local/Android/Sdk/platforms/android-36/android.jar")
        if javac is None or not javac.is_file() or not android_jar.is_file():
            self.skipTest("JDK javac or Android SDK android.jar is unavailable")
        sources = sorted((Path(__file__).resolve().parent.parent / "android/runtime/src").rglob("*.java"))
        aapt2 = android_jar.parent.parent.parent / "build-tools/36.0.0" / ("aapt2.exe" if os.name == "nt" else "aapt2")
        if not aapt2.is_file():
            self.skipTest("Android aapt2 is unavailable")
        root = Path(__file__).resolve().parent.parent
        with tempfile.TemporaryDirectory() as temp:
            work = Path(temp)
            compiled = work / "resources.zip"
            generated = work / "generated"
            for command in [
                [str(aapt2), "compile", "--dir", str(root / "android/runtime/res"), "-o", str(compiled)],
                [str(aapt2), "link", "-I", str(android_jar), "--manifest", str(root / "android/runtime/AndroidManifest.xml"), "--java", str(generated), "--auto-add-overlay", "-R", str(compiled), "-o", str(work / "resources.apk")],
            ]:
                linked = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
                self.assertEqual(linked.returncode, 0, linked.stdout + linked.stderr)
            sources += sorted(generated.rglob("R.java"))
            sources += sorted((root / "android/runtime/tests").rglob("*.java"))
            result = subprocess.run(
                [str(javac), "-encoding", "UTF-8", "-source", "8", "-target", "8", "-bootclasspath", os.pathsep.join((str(android_jar), str(aapt2.parent / "core-lambda-stubs.jar"))),
                 "-d", temp, *map(str, sources)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            java = javac.with_name("java.exe" if os.name == "nt" else "java")
            contract = subprocess.run(
                [str(java), "-cp", os.pathsep.join((temp, str(android_jar))), "dev.nsgo.pideckv2.runtime.PhoneBridgeCancellationTest"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10, check=False,
            )
            self.assertEqual(contract.returncode, 0, contract.stdout + contract.stderr)
            self.assertIn("PIDECK_CANCEL_CONTRACT_OK", contract.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
