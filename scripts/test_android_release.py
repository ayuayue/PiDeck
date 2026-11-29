"""Android release artifact checks use only temporary files and fake signatures."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from android_release import prepare_release


class AndroidReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.releases = Path(temporary.name)
        self.apk = self.releases / "PiDeck-V2-1.2.3-android_arm64.apk"
        self.apk.write_bytes(b"fake APK contents\x00")
        self.download = self.releases / "PiDeck-V2-android-arm64.apk"
        self.appcast = self.releases / "appcast-android_arm64.xml"

    def write_appcast(self, enclosure):
        self.appcast.write_text(
            '<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">'
            f"<channel><item>{enclosure}</item></channel></rss>",
            encoding="utf-8",
        )

    def test_signed_release_preserves_original_and_feed_channel(self):
        for channel in ("nsgo-stable", "nsgo-dev"):
            with self.subTest(channel=channel):
                self.write_appcast(
                    f'<enclosure url="https://example.invalid/releases/download/{channel}/{self.apk.name}" '
                    'sparkle:edSignature="fixture-signature" />'
                )
                feed = self.appcast.read_bytes()
                self.download.write_bytes(b"old fixed-name attachment")

                prepare_release(self.releases, require_signature=True)

                self.assertEqual(self.download.read_bytes(), b"fake APK contents\x00")
                self.assertEqual(self.apk.read_bytes(), b"fake APK contents\x00")
                self.assertEqual(self.appcast.read_bytes(), feed)

    def test_requires_exactly_one_original_apk(self):
        cases = ((), (self.download.name,), (self.apk.name, "another.apk"))
        for names in cases:
            with self.subTest(names=names), tempfile.TemporaryDirectory() as directory:
                releases = Path(directory)
                for name in names:
                    (releases / name).write_bytes(b"fake APK")

                with self.assertRaisesRegex(ValueError, "exactly one original APK"):
                    prepare_release(releases, require_signature=False)

                self.assertEqual(sorted(path.name for path in releases.iterdir()), sorted(names))

    def test_signed_release_rejects_missing_empty_or_unnamespaced_signature(self):
        for signature in ("", 'sparkle:edSignature=""', 'sparkle:edSignature="  "', 'edSignature="fixture"'):
            with self.subTest(signature=signature):
                self.write_appcast(f'<enclosure url="https://example.invalid/{self.apk.name}" {signature} />')

                with self.assertRaisesRegex(ValueError, "edSignature"):
                    prepare_release(self.releases, require_signature=True)

                self.assertFalse(self.download.exists())
                self.assertEqual(self.apk.read_bytes(), b"fake APK contents\x00")

    def test_signed_release_rejects_url_for_other_apk_or_fixed_alias(self):
        for filename in ("another.apk", self.download.name):
            with self.subTest(filename=filename):
                self.write_appcast(
                    f'<enclosure url="https://example.invalid/{filename}" sparkle:edSignature="fixture" />'
                )

                with self.assertRaisesRegex(ValueError, "original APK"):
                    prepare_release(self.releases, require_signature=True)

                self.assertFalse(self.download.exists())

    def test_signed_release_rejects_missing_malformed_or_empty_appcast(self):
        for content in (None, "<rss>", "<rss><channel /></rss>"):
            with self.subTest(content=content):
                self.appcast.unlink(missing_ok=True)
                if content is not None:
                    self.appcast.write_text(content, encoding="utf-8")

                with self.assertRaises(ValueError):
                    prepare_release(self.releases, require_signature=True)

                self.assertFalse(self.download.exists())

    def test_unsigned_manual_build_does_not_require_appcast(self):
        prepare_release(self.releases, require_signature=False)

        self.assertEqual(self.download.read_bytes(), self.apk.read_bytes())
        self.assertFalse(self.appcast.exists())

    def test_cli_checks_signature_only_when_key_is_present(self):
        command = [sys.executable, "-B", str(Path(__file__).with_name("android_release.py")), str(self.releases)]
        signed = subprocess.run(
            command, env={"NSGO_UPDATES_KEY": "fixture-only"}, capture_output=True, text=True, timeout=10
        )
        self.assertNotEqual(signed.returncode, 0)
        self.assertIn("appcast", signed.stderr)
        self.assertFalse(self.download.exists())

        unsigned = subprocess.run(command, env={}, capture_output=True, text=True, timeout=10)
        self.assertEqual(unsigned.returncode, 0, unsigned.stderr)
        self.assertEqual(self.download.read_bytes(), self.apk.read_bytes())


if __name__ == "__main__":
    unittest.main()
