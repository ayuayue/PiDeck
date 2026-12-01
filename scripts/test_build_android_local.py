"""Lean local/remote APK packaging, with no network or Android SDK required."""
import json
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

import build_android_local as builder
from test_build_android_runtime import valid_manifest


class LocalAPKTests(unittest.TestCase):
    def test_default_source_requires_no_local_bundle(self):
        source = builder.runtime_source()
        self.assertEqual(source["url"], "https://github.com/ayuayue/PiDeck/releases/download/android-runtime-v1/runtime.json")
        self.assertEqual(source["mirrors"], ["https://atomgit.com/ayuayue/PiDeck/releases/download/android-runtime-v1/runtime.json"])
        with tempfile.TemporaryDirectory() as temporary:
            assets = Path(temporary) / "assets"
            builder.write_assets(assets, source)
            self.assertEqual(sorted(path.name for path in assets.iterdir()), ["runtime-source.json", "strings.json"])
            self.assertEqual(json.loads((assets / "runtime-source.json").read_text()), source)

    def test_release_manifest_selects_download_endpoint_without_zip(self):
        with tempfile.TemporaryDirectory() as temporary:
            manifest = Path(temporary) / "runtime.json"
            value = valid_manifest()
            manifest.write_text(json.dumps(value), encoding="utf-8")
            source = builder.runtime_source(manifest)
            self.assertEqual(source["url"], value["url"].rsplit("/", 1)[0] + "/runtime.json")
            self.assertNotIn("mirrors", source)
            value["url"] = "https://github.com/ayuayue/PiDeck/releases/download/android-runtime-v2/PiDeck-Runtime-linux-arm64.zip"
            manifest.write_text(json.dumps(value), encoding="utf-8")
            self.assertEqual(builder.runtime_source(manifest)["mirrors"], [
                "https://atomgit.com/ayuayue/PiDeck/releases/download/android-runtime-v2/runtime.json"])
            value["sha256"] = "invalid"
            manifest.write_text(json.dumps(value), encoding="utf-8")
            with self.assertRaises(builder.BuildError):
                builder.runtime_source(manifest)

    def test_packaged_apk_has_source_and_bridge_but_no_linux_bundle(self):
        with tempfile.TemporaryDirectory() as temporary:
            apk = Path(temporary) / "local.apk"
            source = builder.runtime_source()
            def write_bundle(content, embedded=False):
                with zipfile.ZipFile(apk, "w") as output:
                    output.writestr("assets/pideck-runtime/runtime-source.json", json.dumps(content))
                    output.writestr("classes.dex", b"Ldev/nsgo/pideckv2/runtime/RuntimeControlView;Ldev/nsgo/pideckv2/runtime/RuntimeService;")
                    if embedded:
                        output.writestr("assets/pideck-runtime/runtime.zip", b"must not be embedded")
            write_bundle(source)
            builder.verify_apk_bundle(apk, source)
            write_bundle(source, embedded=True)
            with self.assertRaisesRegex(builder.BuildError, "embedding"):
                builder.verify_apk_bundle(apk, source)
            write_bundle({"url": "https://other.invalid/runtime.json"})
            with self.assertRaisesRegex(builder.BuildError, "download source"):
                builder.verify_apk_bundle(apk, source)

    def test_manifest_adds_only_private_service_and_preserves_host(self):
        source = '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="dev.oneo.nsgo.NsgoActivity" android:exported="true" /></application></manifest>'
        result = ET.fromstring(builder.patch_manifest(source))
        application = result.find("application")
        service = application.find("service")
        self.assertEqual(service.get(builder.ANDROID + "name"), builder.SERVICE)
        self.assertEqual(service.get(builder.ANDROID + "exported"), "false")
        self.assertIsNotNone(application.find("activity"))
        self.assertIsNone(application.find("service/intent-filter"))
        with self.assertRaises(builder.BuildError):
            builder.patch_manifest(builder.patch_manifest(source))

    def test_packager_refuses_changed_framework_and_requires_small_assets(self):
        original = 'return append([]apk.File{{Name: "classes.dex", Data: androidruntime.ClassesDex}}, classes...), nil'
        patched = builder.patch_packager(original)
        self.assertIn('PIDECK_LOCAL_RUNTIME_ASSETS', patched)
        self.assertIn('"runtime-source.json", "strings.json"', patched)
        self.assertNotIn('"runtime.zip"', patched)
        self.assertIn('if err != nil { return nil, err }', patched)
        with self.assertRaises(builder.BuildError):
            builder.patch_packager('return files, nil')

    def test_local_flag_preserves_signing_version_and_existing_linker_flags(self):
        for flags in ([], ["-ldflags", "-X main.version=custom"], ["-ldflags=-s -w"]):
            values = ["build", "-target", "android_arm64", "-version", "2.1.0", "-keystore", "release.p12", *flags]
            result = builder.local_build_arguments(values)
            self.assertEqual(result[:7], values[:7])
            self.assertEqual(values[-len(flags):] if flags else [], flags)
            self.assertEqual(" ".join(result).count("androidLocalRuntime=1"), 1)
            if flags:
                self.assertIn(flags[-1], " ".join(result))

    def test_catalog_has_native_progress_and_failure_text(self):
        for language in ('en', 'zh'):
            catalog = builder.string_catalog()[language]
            for key in ('runtime_running', 'runtime_failed', 'runtime_download_progress'):
                self.assertTrue(catalog[key])


if __name__ == "__main__":
    unittest.main()
