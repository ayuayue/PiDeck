#!/usr/bin/env python3
"""Verify local runtime artifacts and write an integrity receipt, not a device acceptance."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import zipfile

import build_android_runtime as builder

ROOT_ARTIFACTS = {builder.RUNTIME_ZIP_NAME, builder.APK_NAME, "runtime.json",
                  "runtime-build-info.json", "runtime-sources.json", "LICENSES.md"}


def stream_digest(stream):
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(block)
    return digest.hexdigest()


def file_info(path):
    with path.open("rb") as stream:
        digest = stream_digest(stream)
    return {"path": str(path), "bytes": path.stat().st_size, "sha256": digest}


def report_status(report, runtime_sha256, checks, marker, test_apk_name):
    if not report or not report.is_file():
        return "not_run"
    binding_path = report.with_suffix(".json")
    if not binding_path.is_file():
        return "unbound"
    binding = json.loads(binding_path.read_text(encoding="utf-8"))
    test_apk = report.parent / test_apk_name
    matches = (binding.get("version") == 1 and binding.get("expectedChecks") == checks
               and binding.get("runtimeApkSha256") == runtime_sha256
               and binding.get("reportSha256") == file_info(report)["sha256"]
               and test_apk.is_file() and binding.get("testApkSha256") == file_info(test_apk)["sha256"])
    if not matches:
        return "stale"
    text = report.read_text(encoding="utf-8")
    passed = re.search(re.escape(marker) + r"(?:\r?\n|$)", text) and "INSTRUMENTATION_CODE: -1" in text.splitlines()
    return "passed" if passed else "failed"


def verify(artifacts, host, phone, main_apk=None, device_report=None, phone_ui_report=None):
    artifacts = artifacts.resolve()
    names = set()
    for line in (artifacts / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        if not match:
            raise ValueError("invalid SHA256SUMS entry")
        expected, name = match.groups()
        builder.validate_archive_path(name)
        path = (artifacts / name).resolve()
        if not path.is_relative_to(artifacts) or name in names:
            raise ValueError("checksum path escapes output or is duplicated")
        if name not in ROOT_ARTIFACTS and not name.startswith("sources/"):
            raise ValueError("unexpected release artifact: " + name)
        if not path.is_file() or file_info(path)["sha256"] != expected:
            raise ValueError("checksum mismatch: " + name)
        names.add(name)
    if not ROOT_ARTIFACTS.issubset(names):
        raise ValueError("required artifact is missing from SHA256SUMS")
    manifest = builder.validate_manifest((artifacts / "runtime.json").read_bytes())
    bundle = artifacts / builder.RUNTIME_ZIP_NAME
    info = file_info(bundle)
    if info["bytes"] != manifest["size"] or info["sha256"] != manifest["sha256"]:
        raise ValueError("runtime ZIP differs from the fixed manifest")
    builder.validate_runtime_archive(bundle)
    with zipfile.ZipFile(bundle) as archive:
        for name, source, label in [("rootfs/opt/pideck/pideck-mobile-host", host, "host"),
                                    ("rootfs/opt/pideck/phone.mjs", phone, "phone extension")]:
            with archive.open(name) as stream:
                packaged_digest = stream_digest(stream)
            if packaged_digest != file_info(source)["sha256"]:
                raise ValueError("packaged " + label + " differs from current input")
    apk = artifacts / builder.APK_NAME
    with zipfile.ZipFile(apk) as archive:
        name = "assets/runtime.json"
        if archive.namelist().count(name) != 1 or archive.getinfo(name).file_size > builder.MAX_MANIFEST_BYTES:
            raise ValueError("invalid APK runtime manifest asset")
        if builder.validate_manifest(archive.read(name)) != manifest:
            raise ValueError("APK runtime manifest differs from ZIP manifest")
    apk_info = file_info(apk)
    expected_sidecar = f"{apk_info['sha256']}  {apk.name}\n"
    if apk.with_suffix(".apk.sha256").read_text(encoding="utf-8") != expected_sidecar:
        raise ValueError("APK checksum sidecar is stale")
    device_status = report_status(device_report, apk_info["sha256"], 8, "PIDECK_RUNTIME_TESTS_PASSED=8",
                                  "PiDeck-Runtime-instrumentation.apk")
    ui_status = report_status(phone_ui_report, apk_info["sha256"], 7, "PIDECK_PHONE_UI_TESTS_PASSED=7",
                             "PiDeck-Runtime-phone-ui.apk")
    result = {"version": 1, "createdAt": datetime.now(timezone.utc).isoformat(),
              "artifactIntegrityPassed": True, "checksumEntries": len(names),
              "currentHostMatches": True, "currentPhoneExtensionMatches": True,
              "apkManifestMatches": True, "bundle": info, "runtimeApk": apk_info,
              "androidInstrumentation": {"scope": "emulator_components", "status": device_status},
              "androidPhoneUi": {"scope": "emulator_phone_ui", "status": ui_status},
              "arm64Acceptance": "not_run", "computerOffFileTask": "not_run", "userApprovedPhoneAction": "not_run"}
    if main_apk:
        result["mainApk"] = file_info(main_apk)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--phone-extension", type=Path, required=True)
    parser.add_argument("--main-apk", type=Path)
    parser.add_argument("--device-report", type=Path)
    parser.add_argument("--phone-ui-report", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = verify(args.artifacts, args.host, args.phone_extension, args.main_apk, args.device_report, args.phone_ui_report)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.output.is_symlink():
        raise ValueError("verification output cannot be a symlink")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=args.output.parent,
                                     prefix=".runtime-verification-", delete=False) as stream:
        pending = Path(stream.name)
        json.dump(result, stream, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    try:
        pending.replace(args.output)
    finally:
        pending.unlink(missing_ok=True)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, builder.BuildError, zipfile.BadZipFile, KeyError) as error:
        print("verify_android_runtime: " + str(error), file=sys.stderr)
        raise SystemExit(1)
