"""Validate Android release artifacts and add the fixed-name download attachment."""

import argparse
import os
import shutil
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote, urlsplit


DOWNLOAD_NAME = "PiDeck-V2-android-arm64.apk"
APPCAST_NAME = "appcast-android_arm64.xml"
SIGNATURE_ATTRIBUTE = "{http://www.andymatuschak.org/xml-namespaces/sparkle}edSignature"


def prepare_release(releases: Path, require_signature: bool) -> None:
    apks = [path for path in releases.glob("*.apk") if path.is_file() and path.name != DOWNLOAD_NAME]
    if len(apks) != 1:
        raise ValueError(f"expected exactly one original APK, found {len(apks)}")
    apk = apks[0]

    if require_signature:
        try:
            enclosure = ET.parse(releases / APPCAST_NAME).find("./channel/item/enclosure")
        except (OSError, ET.ParseError) as error:
            raise ValueError(f"{APPCAST_NAME} is missing or invalid") from error
        if enclosure is None or not enclosure.get(SIGNATURE_ATTRIBUTE, "").strip():
            raise ValueError("Android appcast enclosure must have a non-empty sparkle:edSignature")
        filename = unquote(urlsplit(enclosure.get("url", "")).path.rsplit("/", 1)[-1])
        if filename != apk.name:
            raise ValueError("Android appcast enclosure URL must name the original APK")

    with tempfile.NamedTemporaryFile(dir=releases, delete=False) as temporary:
        temporary_path = Path(temporary.name)
    try:
        shutil.copyfile(apk, temporary_path)
        temporary_path.replace(releases / DOWNLOAD_NAME)
    finally:
        temporary_path.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("releases", type=Path, nargs="?", default=Path("dist/releases"))
    args = parser.parse_args()
    try:
        prepare_release(args.releases, require_signature=bool(os.environ.get("NSGO_UPDATES_KEY")))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Android release validation failed: {error}\n")
