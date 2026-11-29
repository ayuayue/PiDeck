#!/usr/bin/env python3
"""Build the standalone PiDeck Runtime APK with only Android SDK and JDK tools."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

PACKAGE_NAME = "dev.nsgo.pideckv2.runtime"
APK_NAME = "PiDeck-Runtime-android-arm64.apk"
RUNTIME_ZIP_NAME = "PiDeck-Runtime-linux-arm64.zip"
MAX_MANIFEST_BYTES = 65536
MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
MAX_EXPANDED_BYTES = 2 * 1024 * 1024 * 1024
MAX_ARCHIVE_ENTRIES = 100000


class BuildError(RuntimeError):
    pass


def validate_manifest(source: Path | bytes | str) -> dict:
    """Read and validate a real bundle-agent manifest; never synthesize one."""
    if isinstance(source, Path):
        raw = source.read_bytes()
    elif isinstance(source, str):
        raw = source.encode("utf-8")
    else:
        raw = source
    if len(raw) > MAX_MANIFEST_BYTES:
        raise BuildError("runtime manifest exceeds 64 KiB")
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BuildError("runtime manifest must be UTF-8 JSON") from exc
    if not isinstance(manifest, dict) or type(manifest.get("version")) is not int or manifest["version"] != 1:
        raise BuildError("runtime manifest version must be 1")
    release = manifest.get("release")
    if not isinstance(release, str) or not release.strip():
        raise BuildError("runtime manifest release must be non-empty")
    url = manifest.get("url")
    if not isinstance(url, str):
        raise BuildError("runtime manifest URL is required")
    parsed = urlsplit(url)
    if parsed.scheme.lower() != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise BuildError("runtime archive URL must be HTTPS without user credentials")
    if PurePosixPath(parsed.path).name != RUNTIME_ZIP_NAME:
        raise BuildError(f"runtime archive URL must name {RUNTIME_ZIP_NAME}")
    digest = manifest.get("sha256")
    if not isinstance(digest, str) or re.fullmatch(r"[0-9a-fA-F]{64}", digest) is None:
        raise BuildError("runtime manifest sha256 must be 64 hexadecimal characters")
    size = manifest.get("size")
    if type(size) is not int or size <= 0 or size > MAX_DOWNLOAD_BYTES:
        raise BuildError("runtime manifest size is outside the supported range")
    return {
        "version": 1,
        "release": release.strip(),
        "url": url,
        "sha256": digest.lower(),
        "size": size,
    }


def validate_archive_path(name: str) -> str:
    """Return a normalized runtime ZIP path or reject traversal/ambiguous names."""
    if not isinstance(name, str) or not name or name.startswith(("/", "\\")) or "\\" in name or "\x00" in name:
        raise BuildError(f"unsafe archive path: {name!r}")
    if re.match(r"^[A-Za-z]:", name):
        raise BuildError(f"drive-qualified archive path: {name!r}")
    normalized = name[:-1] if name.endswith("/") else name
    parts = normalized.split("/")
    if not normalized or any(part in ("", ".", "..") for part in parts):
        raise BuildError(f"unsafe archive path: {name!r}")
    return normalized


def _allowed_archive_path(name: str, is_dir: bool) -> bool:
    if name == "runtime-links.json":
        return not is_dir
    if name == "bin" or name == "lib" or name == "rootfs" or name in ("libexec", "libexec/proot", "licenses", "share"):
        return is_dir
    if name == "bin/proot":
        return not is_dir
    return name.startswith(("rootfs/", "lib/", "libexec/proot/", "licenses/", "share/"))


def validate_runtime_archive(path: Path) -> dict:
    """Check archive names, entry types, expansion, and delayed symlink metadata."""
    seen: set[str] = set()
    regular: set[str] = set()
    directories: set[str] = set()
    expanded = 0
    links_manifest: dict | None = None
    try:
        archive = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as exc:
        raise BuildError("runtime archive is not a readable ZIP") from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ARCHIVE_ENTRIES:
            raise BuildError("runtime archive contains too many entries")
        for info in infos:
            name = validate_archive_path(info.orig_filename)
            is_dir = info.is_dir()
            if name in seen:
                raise BuildError(f"duplicate archive path: {name}")
            seen.add(name)
            mode = (info.external_attr >> 16) & 0xFFFF
            kind = stat.S_IFMT(mode)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise BuildError(f"non-regular archive entry: {name}")
            if kind == stat.S_IFDIR and not is_dir or kind == stat.S_IFREG and is_dir:
                raise BuildError(f"archive entry type mismatch: {name}")
            if not _allowed_archive_path(name, is_dir):
                raise BuildError(f"unexpected runtime archive path: {name}")
            if is_dir:
                directories.add(name)
                continue
            expanded += info.file_size
            if info.file_size < 0 or expanded > MAX_EXPANDED_BYTES:
                raise BuildError("runtime archive expansion limit exceeded")
            regular.add(name)
            if name == "runtime-links.json":
                if info.file_size > 2 * 1024 * 1024:
                    raise BuildError("runtime-links.json is too large")
                try:
                    links_manifest = json.loads(archive.read(info).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise BuildError("runtime-links.json is invalid JSON") from exc
    required = {
        "bin/proot",
        "runtime-links.json",
        "rootfs/opt/pideck/install.sh",
        "rootfs/opt/pideck/pideck-mobile-host",
        "rootfs/opt/pideck/node/bin/node",
        "rootfs/opt/pideck/phone.mjs",
    }
    shells = {"rootfs/bin/bash", "rootfs/usr/bin/bash"} & regular
    if not shells:
        raise BuildError("runtime archive is missing its regular bash executable")
    if not required.issubset(regular):
        raise BuildError(f"runtime archive is missing required files: {sorted(required - regular)}")
    if not isinstance(links_manifest, dict) or type(links_manifest.get("version")) is not int or links_manifest["version"] != 1:
        raise BuildError("runtime-links.json version must be 1")
    links = links_manifest.get("symlinks")
    executables = links_manifest.get("executables")
    if not isinstance(links, list) or not isinstance(executables, list):
        raise BuildError("runtime-links.json requires symlinks and executables arrays")
    link_paths: set[str] = set()
    for link in links:
        if not isinstance(link, dict) or not isinstance(link.get("path"), str) or not isinstance(link.get("target"), str):
            raise BuildError("invalid runtime symlink record")
        path_name = validate_archive_path(link["path"])
        target = link["target"]
        if not path_name.startswith(("rootfs/", "lib/", "libexec/proot/", "share/")) or not target or "\\" in target or "\x00" in target:
            raise BuildError("invalid runtime symlink path or target")
        if path_name in link_paths or path_name in regular:
            raise BuildError("duplicate runtime symlink path")
        link_paths.add(path_name)
        if target.startswith("/"):
            if not path_name.startswith("rootfs/"):
                raise BuildError("absolute symlinks are permitted only within rootfs")
        else:
            target_parts = list(PurePosixPath(path_name).parent.parts)
            for part in target.split("/"):
                if part in ("", "."):
                    continue
                if part == "..":
                    if len(target_parts) <= 1:
                        raise BuildError("runtime symlink target escapes its root")
                    target_parts.pop()
                else:
                    target_parts.append(part)
            if not target_parts or target_parts[0] != path_name.split("/", 1)[0]:
                raise BuildError("runtime symlink target escapes its root")
    for link in link_paths:
        parent = PurePosixPath(link).parent
        while str(parent) not in (".", ""):
            if str(parent) in link_paths:
                raise BuildError("a symlink cannot contain another symlink path")
            parent = parent.parent
        if any(member.startswith(link + "/") for member in regular | directories):
            raise BuildError("a symlink cannot shadow an archive directory")
    if not all(isinstance(item, str) for item in executables):
        raise BuildError("executable paths must be strings")
    executable_paths = {validate_archive_path(item) for item in executables}
    if len(executable_paths) != len(executables) or not executable_paths.issubset(regular):
        raise BuildError("executables must list unique regular archive files")
    required_executables = {"bin/proot", "rootfs/opt/pideck/pideck-mobile-host", "rootfs/opt/pideck/node/bin/node"}
    if not required_executables.issubset(executable_paths) or not shells.intersection(executable_paths):
        raise BuildError("runtime-links.json must mark the shell, host, and Node executable")
    return links_manifest


def java_tool(java_home: Path, name: str) -> Path:
    suffix = ".exe" if os.name == "nt" else ""
    tool = java_home / "bin" / (name + suffix)
    if not tool.is_file():
        raise BuildError(f"JDK tool is missing: {tool}")
    return tool


def run(command: list[str | Path], *, cwd: Path | None = None) -> None:
    args = [str(arg) for arg in command]
    try:
        subprocess.run(args, cwd=cwd, check=True)
    except FileNotFoundError as exc:
        raise BuildError(f"required SDK/JDK tool was not found: {args[0]}") from exc
    except subprocess.CalledProcessError as exc:
        raise BuildError(f"tool failed with exit code {exc.returncode}: {args[0]}") from exc


def write_apk_checksums(output: Path) -> str:
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    entry = f"{digest}  {output.name}\n"
    sums = output.parent / "SHA256SUMS"
    lines = sums.read_text(encoding="utf-8").splitlines(keepends=True) if sums.exists() else []
    lines = [line for line in lines if line.rstrip("\r\n").partition("  ")[2] != output.name]
    lines.append(entry)
    for path, content in [(output.with_suffix(output.suffix + ".sha256"), entry), (sums, "".join(sorted(lines)))]:
        if path.is_symlink():
            raise BuildError("checksum output cannot be a symlink")
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, prefix=".checksum-", delete=False) as temporary:
            pending = Path(temporary.name)
            temporary.write(content)
            temporary.flush()
            os.fsync(temporary.fileno())
        try:
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)
    return digest


def build_apk(manifest_path: Path, sdk: Path, java_home: Path, output: Path) -> tuple[Path, str]:
    root = Path(__file__).resolve().parent.parent
    runtime_dir = root / "android" / "runtime"
    manifest = validate_manifest(manifest_path)
    bundle = manifest_path.parent / RUNTIME_ZIP_NAME
    if bundle.exists():
        if bundle.is_symlink() or not bundle.is_file() or bundle.stat().st_size != manifest["size"]:
            raise BuildError("adjacent runtime ZIP does not match manifest size/type")
        digest = hashlib.sha256()
        with bundle.open("rb") as stream:
            while block := stream.read(1024 * 1024):
                digest.update(block)
        if digest.hexdigest() != manifest["sha256"]:
            raise BuildError("adjacent runtime ZIP does not match manifest SHA-256")
        validate_runtime_archive(bundle)
    aapt2 = sdk / "build-tools" / "36.0.0" / ("aapt2.exe" if os.name == "nt" else "aapt2")
    zipalign = sdk / "build-tools" / "36.0.0" / ("zipalign.exe" if os.name == "nt" else "zipalign")
    platform_jar = sdk / "platforms" / "android-36" / "android.jar"
    lambda_stubs = sdk / "build-tools" / "36.0.0" / "core-lambda-stubs.jar"
    d8_jar = sdk / "build-tools" / "36.0.0" / "lib" / "d8.jar"
    apksigner_jar = sdk / "build-tools" / "36.0.0" / "lib" / "apksigner.jar"
    for required in (aapt2, zipalign, platform_jar, lambda_stubs, d8_jar, apksigner_jar):
        if not required.is_file():
            raise BuildError(f"required Android SDK tool is missing: {required}")
    java = java_tool(java_home, "java")
    javac = java_tool(java_home, "javac")
    keytool = java_tool(java_home, "keytool")
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    keystore = output.parent / "PiDeck-Runtime-debug.keystore"
    if not keystore.exists():
        run([keytool, "-genkeypair", "-keystore", keystore, "-storepass", "android", "-keypass", "android",
             "-alias", "androiddebugkey", "-dname", "CN=Android Debug,O=Android,C=US", "-keyalg", "RSA",
             "-keysize", "2048", "-validity", "10000"])
    with tempfile.TemporaryDirectory(prefix="pideck-runtime-build-", dir=output.parent) as temporary:
        work = Path(temporary)
        compiled_res = work / "compiled-res.zip"
        generated = work / "generated"
        assets = work / "assets"
        classes = work / "classes"
        dex_dir = work / "dex"
        for directory in (generated, assets, classes, dex_dir):
            directory.mkdir()
        (assets / "runtime.json").write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        run([aapt2, "compile", "--dir", runtime_dir / "res", "-o", compiled_res])
        base_apk = work / "base.apk"
        run([aapt2, "link", "-I", platform_jar, "--manifest", runtime_dir / "AndroidManifest.xml",
             "--java", generated, "--min-sdk-version", "28", "--target-sdk-version", "28",
             "--version-code", "1", "--version-name", "1.0", "--auto-add-overlay",
             "-A", assets, "-R", compiled_res, "-o", base_apk])
        sources = sorted((runtime_dir / "src").rglob("*.java")) + sorted(generated.rglob("R.java"))
        if not sources:
            raise BuildError("no Android Java sources found")
        run([javac, "-encoding", "UTF-8", "-source", "8", "-target", "8", "-bootclasspath", os.pathsep.join((str(platform_jar), str(lambda_stubs))),
             "-d", classes, *sources])
        run([java, "-cp", d8_jar, "com.android.tools.r8.D8", "--min-api", "28", "--lib", platform_jar,
             "--output", dex_dir, *sorted(classes.rglob("*.class"))])
        unsigned = work / "unsigned.apk"
        shutil.copyfile(base_apk, unsigned)
        dex_files = sorted(dex_dir.glob("classes*.dex"))
        if not dex_files:
            raise BuildError("D8 did not produce a dex file")
        with zipfile.ZipFile(unsigned, "a", compression=zipfile.ZIP_STORED) as apk:
            for dex_file in dex_files:
                apk.write(dex_file, dex_file.name, compress_type=zipfile.ZIP_STORED)
        aligned = work / "aligned.apk"
        run([zipalign, "-f", "4", unsigned, aligned])
        signed = work / "signed.apk"
        run([java, "-jar", apksigner_jar, "sign", "--ks", keystore, "--ks-key-alias", "androiddebugkey",
             "--ks-pass", "pass:android", "--key-pass", "pass:android", "--v4-signing-enabled", "false", "--out", signed, aligned])
        run([java, "-jar", apksigner_jar, "verify", "--verbose", signed])
        signed.replace(output)
    digest = write_apk_checksums(output)
    return output, digest


def default_output(repo_root: Path) -> Path:
    return repo_root / "dist" / APK_NAME


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-manifest", required=True, type=Path, help="real bundle-agent runtime.json")
    parser.add_argument("--sdk", required=True, type=Path, help="Android SDK root")
    parser.add_argument("--java-home", required=True, type=Path, help="installed JDK home (no download performed)")
    parser.add_argument("--output", type=Path, default=default_output(root), help=f"output APK (default: dist/{APK_NAME})")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        apk, digest = build_apk(args.runtime_manifest, args.sdk, args.java_home, args.output)
    except (BuildError, OSError) as exc:
        print(f"build_android_runtime: {exc}", file=sys.stderr)
        return 2
    print(f"APK: {apk}")
    print(f"SHA256: {digest}")
    print("Debug-signed only; releases require a fixed release keystore and signature continuity.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
