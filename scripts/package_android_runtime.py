#!/usr/bin/env python3
"""Build the optional Android runner's linux-arm64 ZIP; Python standard library only."""

import argparse
import io
import json
import os
import re
import shutil
import struct
import sys
import tarfile
import tempfile
import urllib.parse
from pathlib import Path

RUNTIME = Path(__file__).resolve().parents[1] / "runtime" / "android"
sys.path.insert(0, str(RUNTIME))
from bundle.archive import TERMUX_PREFIX, Tree, import_archive, node_root, read_deb  # noqa: E402
from bundle.sources import (dependency_closure, fetch_inputs, https_url, sha256,  # noqa: E402
                            replay_inputs, stanzas, verify)

ZIP_NAME = "PiDeck-Runtime-linux-arm64.zip"
PI_VERSION = "1.6.1"
ANDROID_SYSTEM_LIBRARIES = {"libc.so", "libdl.so", "libm.so", "liblog.so", "libandroid.so", "libz.so"}


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def elf(path, label):
    """Check the architecture and read DT_NEEDED without running cross-built code."""
    data = Path(path).read_bytes()
    if (len(data) < 64 or data[:6] != b"\x7fELF\x02\x01" or
            struct.unpack_from("<H", data, 18)[0] != 183 or
            struct.unpack_from("<H", data, 16)[0] not in (2, 3)):
        raise ValueError(f"{label} must be a little-endian AArch64 ELF executable/shared object")
    offset, entry_size, count = (struct.unpack_from("<Q", data, 32)[0],
                                struct.unpack_from("<H", data, 54)[0],
                                struct.unpack_from("<H", data, 56)[0])
    if not count or entry_size < 56 or offset + entry_size * count > len(data):
        raise ValueError(f"{label}: invalid ELF program headers")
    loads, dynamic = [], None
    for i in range(count):
        kind, _, start, address, _, size, _, _ = struct.unpack_from("<IIQQQQQQ", data, offset + i * entry_size)
        if start + size > len(data):
            raise ValueError(f"{label}: truncated ELF segment")
        if kind == 1:
            loads.append((address, start, size))
        elif kind == 2:
            dynamic = (start, size)
    if dynamic is None:
        return []
    start, size = dynamic
    strings, string_size, needed = None, None, []
    if size % 16:
        raise ValueError(f"{label}: malformed ELF dynamic table")
    for i in range(start, start + size, 16):
        tag, value = struct.unpack_from("<qQ", data, i)
        if tag == 0:
            break
        if tag == 1:
            needed.append(value)
        elif tag == 5:
            strings = value
        elif tag == 10:
            string_size = value
    if not needed:
        return []
    for address, file_offset, file_size in loads:
        if strings is not None and address <= strings < address + file_size:
            strings = file_offset + strings - address
            break
    else:
        raise ValueError(f"{label}: invalid ELF string-table address")
    if string_size is None or strings + string_size > len(data):
        raise ValueError(f"{label}: invalid ELF string-table size")
    result = []
    for offset in needed:
        if offset >= string_size:
            raise ValueError(f"{label}: invalid DT_NEEDED offset")
        end = data.find(b"\0", strings + offset, strings + string_size)
        if end < 0:
            raise ValueError(f"{label}: unterminated DT_NEEDED string")
        result.append(data[strings + offset:end].decode("ascii"))
    return result


def atomic_bytes(path, data):
    path = Path(path)
    if path.is_symlink():
        raise ValueError(f"refusing symlink output: {path}")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".runtime-", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def bundle_url(url):
    https_url(url)
    parsed = urllib.parse.urlsplit(url)
    if parsed.query or urllib.parse.unquote(parsed.path).rsplit("/", 1)[-1] != ZIP_NAME:
        raise ValueError(f"--url must be the planned HTTPS release URL ending in /{ZIP_NAME}")
    return url


def checked_inputs(args):
    if args.input_lock:
        if args.fetch or any((args.ubuntu, args.node, args.proot, args.library,
                              args.ubuntu_sha256, args.node_sha256, args.proot_sha256, args.library_sha256)):
            raise ValueError("--input-lock cannot be combined with --fetch or explicit archives")
        if not args.cache_dir:
            raise ValueError("--input-lock requires --cache-dir with the recorded archives")
        return replay_inputs(args.input_lock, args.cache_dir)
    if args.fetch:
        if any((args.ubuntu, args.ubuntu_sha256, args.node, args.node_sha256, args.proot,
                args.proot_sha256, args.library, args.library_sha256)):
            raise ValueError("use --fetch or explicit archive paths+hashes, not both")
        return fetch_inputs(args.cache_dir or args.output / ".inputs", args.node_version, args.proxy)
    pairs = [("ubuntu", args.ubuntu, args.ubuntu_sha256), ("node", args.node, args.node_sha256),
             ("proot", args.proot, args.proot_sha256)]
    if len(args.library) != len(args.library_sha256):
        raise ValueError("each --library requires a corresponding --library-sha256, in the same order")
    result = {"libraries": [], "records": [], "sources": []}
    for name, path, digest in pairs:
        if path is None or digest is None:
            raise ValueError(f"--{name} and --{name}-sha256 are required without --fetch")
        record = verify(path, digest)
        record.update({"role": name, "source": "explicit-input"})
        result[name] = (path, record)
        result["records"].append(record)
    for path, digest in zip(args.library, args.library_sha256):
        record = verify(path, digest)
        record.update({"role": "library", "source": "explicit-input"})
        result["libraries"].append((path, record))
        result["records"].append(record)
    return result


def add_debs(tree, inputs):
    packages = {}
    for role, pair in [("proot", inputs["proot"])] + [("library", p) for p in inputs["libraries"]]:
        path, record = pair
        control, payload = read_deb(path)
        parsed = stanzas(control)
        if len(parsed) != 1:
            raise ValueError("Debian control must contain one package stanza")
        package = parsed[0]
        name = package.get("Package", "")
        if not re.fullmatch(r"[a-z0-9][a-z0-9+.-]*", name) or not package.get("Version"):
            raise ValueError("Debian package requires a valid Package and Version")
        if package.get("Architecture") not in ("aarch64", "all"):
            raise ValueError(f"not a Termux aarch64 package: {path.name}")
        if (role == "proot" and name != "proot") or name in packages:
            raise ValueError(f"incorrect/duplicate Termux package: {name}")
        packages[name] = package
        record.update({"package": name, "version": package["Version"]})
        import_archive(tree, io.BytesIO(payload), strip_prefix=TERMUX_PREFIX, termux=True)
        # Preserve package metadata including Homepage/maintainer and dependency/license references.
        tree.add_bytes(f"licenses/termux/{name}/control", control.encode("utf-8"))
    closure = dependency_closure(packages)
    if set(closure) != set(packages):
        raise ValueError("--library inputs must be exactly proot's recursive dependency closure")
    return packages


def validate_payload(tree):
    tree.validate()
    required = ["rootfs/usr/lib/os-release", "rootfs/usr/bin/bash", "rootfs/opt/pideck/node/bin/node",
                "rootfs/opt/pideck/node/bin/npm", "bin/proot", "libexec/proot/loader"]
    for path in required:
        resolved = tree.resolved(path)
        if resolved not in tree.files:
            raise ValueError(f"required runtime file missing: {path}")
    os_release = tree.files["rootfs/usr/lib/os-release"].blob.read_text(encoding="utf-8")
    if not re.search(r'^ID=[\'"]?ubuntu[\'"]?$', os_release, re.MULTILINE):
        raise ValueError("rootfs is not Ubuntu (usr/lib/os-release)")
    elf(tree.files["rootfs/opt/pideck/node/bin/node"].blob, "Node")
    if not tree.files["bin/proot"].mode & 0o111:
        raise ValueError("Termux proot lost its executable mode")
    libraries = {p.rsplit("/", 1)[-1] for p in list(tree.files) + list(tree.links) if p.startswith("lib/")}
    for path, file in tree.files.items():
        if path == "bin/proot" or (path.startswith("lib/") and ".so" in path.rsplit("/", 1)[-1]):
            for needed in elf(file.blob, path):
                if needed not in ANDROID_SYSTEM_LIBRARIES and (needed not in libraries or tree.resolved("lib/" + needed) not in tree.files):
                    raise ValueError(f"missing Android-side ELF dependency: {path} needs {needed}")


def build(args):
    if args.pi_version != PI_VERSION:
        raise ValueError(f"this runtime locks --pi-version to {PI_VERSION}")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", args.release) or ".." in args.release:
        raise ValueError("--release must be a single safe release tag")
    bundle_url(args.url)
    for path, role in [(args.host, "host"), (args.phone_extension, "phone-extension")]:
        if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"--{role} requires a nonempty regular file")
    elf(args.host, "host")
    args.phone_extension.read_text(encoding="utf-8")
    inputs = checked_inputs(args)  # Verify every upstream archive before attempting to parse it.
    args.output.mkdir(parents=True, exist_ok=True)
    if args.output.is_symlink():
        raise ValueError("output directory cannot be a symlink")
    config = json.loads((RUNTIME / "runtime-config.json").read_text(encoding="utf-8"))
    config.update({"release": args.release, "piVersion": args.pi_version})
    with tempfile.TemporaryDirectory(prefix="pideck-runtime-") as scratch:
        tree = Tree(scratch)
        import_archive(tree, inputs["ubuntu"][0], prefix="rootfs")
        root, node_version = node_root(inputs["node"][0])
        if args.node_version and args.node_version != node_version:
            raise ValueError("--node-version does not match Node archive root")
        import_archive(tree, inputs["node"][0], prefix="rootfs/opt/pideck/node", strip_prefix=root)
        packages = add_debs(tree, inputs)
        tree.add_path("rootfs/opt/pideck/pideck-mobile-host", args.host, 0o755)
        tree.add_path("rootfs/opt/pideck/phone.mjs", args.phone_extension)
        tree.add_path("rootfs/opt/pideck/install.sh", RUNTIME / "install.sh", 0o755)
        tree.add_bytes("rootfs/opt/pideck/runtime-config.json", json_bytes(config))
        tree.add_path("licenses/PiDeck-Runtime-NOTICES.md", RUNTIME / "NOTICES.md")
        local_inputs = []
        for path, role in [(args.host, "host"), (args.phone_extension, "phone-extension"),
                           (RUNTIME / "install.sh", "installer"), (RUNTIME / "runtime-config.json", "config-template"),
                           (RUNTIME / "NOTICES.md", "notices")]:
            local_inputs.append(dict(verify(path, sha256(path)), role=role))
        info = {"version": 1, "release": args.release, "platform": "linux-arm64", "piVersion": args.pi_version,
                "nodeVersion": node_version, "inputs": inputs["records"], "localInputs": local_inputs,
                "termuxPackages": [{"package": n, "version": p["Version"]} for n, p in sorted(packages.items())],
                "omittedAndroidDeviceNodes": sorted(tree.skipped),
                "reproducibility": "Fixed ZIP timestamps/order/modes; preserve these exact input bytes and hashes."}
        tree.add_bytes("licenses/runtime-build-info.json", json_bytes(info))
        tree.add_bytes("licenses/runtime-sources.json", json_bytes({"version": 1, "sources": inputs["records"]}))
        validate_payload(tree)
        metadata = json_bytes(tree.metadata())
        with tempfile.NamedTemporaryFile(dir=args.output, prefix=".bundle-", delete=False) as temporary:
            temporary_path = Path(temporary.name)
        try:
            tree.write_zip(temporary_path, metadata)
            destination = args.output / ZIP_NAME
            if destination.is_symlink():
                raise ValueError("bundle output cannot be a symlink")
            temporary_path.replace(destination)
        finally:
            temporary_path.unlink(missing_ok=True)
    atomic_bytes(args.output / "runtime-build-info.json", json_bytes(info))
    atomic_bytes(args.output / "runtime-sources.json", json_bytes({"version": 1, "sources": inputs["records"]}))
    atomic_bytes(args.output / "LICENSES.md", (RUNTIME / "NOTICES.md").read_bytes())
    for source, record in inputs["sources"]:
        sources_dir = args.output / "sources"
        sources_dir.mkdir(exist_ok=True)
        if sources_dir.is_symlink():
            raise ValueError("sources output directory cannot be a symlink")
        # Source packages are bounded by Downloader and verified before arriving here.
        atomic_bytes(sources_dir / record["file"], source.read_bytes())
    manifest = {"version": 1, "release": args.release, "url": args.url,
                "sha256": sha256(destination), "size": destination.stat().st_size}
    atomic_bytes(args.output / "runtime.json", json_bytes(manifest))
    bundle_artifacts = {ZIP_NAME, "runtime.json", "runtime-build-info.json", "runtime-sources.json", "LICENSES.md"}
    artifacts = sorted(args.output / name for name in bundle_artifacts)
    artifacts += sorted((args.output / "sources").glob("*"))
    atomic_bytes(args.output / "SHA256SUMS", "".join(f"{sha256(p)}  {p.relative_to(args.output).as_posix()}\n"
                                                    for p in artifacts).encode("utf-8"))
    return manifest


def parser():
    result = argparse.ArgumentParser(description=__doc__)
    for name in ("ubuntu", "node", "proot"):
        result.add_argument("--" + name, type=Path)
        result.add_argument("--" + name + "-sha256")
    result.add_argument("--library", type=Path, action="append", default=[])
    result.add_argument("--library-sha256", action="append", default=[])
    result.add_argument("--host", type=Path, required=True)
    result.add_argument("--phone-extension", type=Path, required=True)
    result.add_argument("--pi-version", default=PI_VERSION)
    result.add_argument("--release", required=True)
    result.add_argument("--url", required=True)
    result.add_argument("--output", type=Path, required=True)
    result.add_argument("--fetch", action="store_true", help="fetch+hash-check official Ubuntu, Node and Termux inputs+sources")
    result.add_argument("--input-lock", type=Path, help="reuse a trusted runtime-build-info.json and recheck cached inputs offline")
    result.add_argument("--node-version", help="explicit X.Y.Z, required with --fetch")
    result.add_argument("--cache-dir", type=Path)
    result.add_argument("--proxy", help="temporary download proxy, e.g. http://127.0.0.1:7890")
    return result


def main(argv=None):
    cli = parser()
    args = cli.parse_args(argv)
    try:
        manifest = build(args)
    except (OSError, ValueError, KeyError, EOFError, tarfile.TarError, UnicodeError) as error:
        cli.exit(1, f"Android runtime packaging failed: {error}\n")
    print(json.dumps(manifest, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
