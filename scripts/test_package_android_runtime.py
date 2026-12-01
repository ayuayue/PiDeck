"""Offline regression tests for the Android runtime bundle (stdlib only)."""

import hashlib
import importlib.util
import io
import json
import stat
import struct
import tarfile
import tempfile
import unittest
import urllib.parse
import zipfile
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location("package_android_runtime", Path(__file__).with_name("package_android_runtime.py"))
pack = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pack)
from bundle import archive, sources  # noqa: E402


def tar_bytes(entries):
    """Entries: (path, bytes) or (path, target, symlink/hardlink)."""
    result = io.BytesIO()
    with tarfile.open(fileobj=result, mode="w") as output:
        for entry in entries:
            item = tarfile.TarInfo(entry[0])
            item.mode = 0o755 if entry[0].endswith(("bash", "node", "proot", "loader")) else 0o644
            if len(entry) == 3:
                item.type = {"symlink": tarfile.SYMTYPE, "hardlink": tarfile.LNKTYPE, "directory": tarfile.DIRTYPE}[entry[2]]
                item.linkname = entry[1]
                output.addfile(item)
            else:
                item.size = len(entry[1])
                output.addfile(item, io.BytesIO(entry[1]))
    return result.getvalue()


def zip_bytes(entries):
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as output:
        for path, data, mode in entries:
            item = zipfile.ZipInfo(path)
            # Preserve the malicious raw name on Windows instead of normalizing the fixture.
            item.filename = path
            item.create_system = 3
            item.external_attr = mode << 16
            output.writestr(item, data)
    return result.getvalue()


def ar_bytes(entries):
    result = bytearray(b"!<arch>\n")
    for name, data in entries:
        header = f"{name + '/':<16}{0:<12}{0:<6}{0:<6}{'100644':<8}{len(data):<10}`\n"
        assert len(header) == 60
        result.extend(header.encode("ascii"))
        result.extend(data)
        if len(data) % 2:
            result.extend(b"\n")
    return bytes(result)


def deb_bytes(control, entries):
    return ar_bytes([("debian-binary", b"2.0\n"),
                     ("control.tar", tar_bytes([("./control", control.encode())])),
                     ("data.tar", tar_bytes(entries))])


def aarch64_elf(needed=()):
    """Minimal PT_LOAD and optional PT_DYNAMIC, sufficient for the static parser."""
    count = 2 if needed else 1
    dynamic_start = 64 + count * 56
    strings = b"\0"
    offsets = []
    for name in needed:
        offsets.append(len(strings))
        strings += name.encode("ascii") + b"\0"
    string_start = dynamic_start + (len(needed) + 3) * 16
    size = string_start + len(strings) if needed else dynamic_start
    result = bytearray(size)
    result[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<HHI", result, 16, 3, 183, 1)
    struct.pack_into("<Q", result, 32, 64)
    struct.pack_into("<HHH", result, 52, 64, 56, count)
    base = 0x400000
    struct.pack_into("<IIQQQQQQ", result, 64, 1, 5, 0, base, base, size, size, 4096)
    if needed:
        dynamic = [(1, offset) for offset in offsets] + [(5, base + string_start), (10, len(strings)), (0, 0)]
        struct.pack_into("<IIQQQQQQ", result, 120, 2, 4, dynamic_start, base + dynamic_start,
                         base + dynamic_start, len(dynamic) * 16, len(dynamic) * 16, 8)
        for index, (tag, value) in enumerate(dynamic):
            struct.pack_into("<qQ", result, dynamic_start + 16 * index, tag, value)
        result[string_start:] = strings
    return bytes(result)


class OfflineCase(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.no_network = mock.patch("urllib.request.OpenerDirector.open", side_effect=AssertionError("network forbidden in unit tests"))
        self.no_network.start()
        self.addCleanup(self.no_network.stop)
        self.tree = archive.Tree(self.root)

    def file(self, name, data):
        path = self.root / name
        path.write_bytes(data)
        return path

    def import_tar(self, entries, **kwargs):
        archive.import_archive(self.tree, io.BytesIO(tar_bytes(entries)), **kwargs)


class ArchiveTests(OfflineCase):
    def test_tar_and_zip_reject_traversal_and_nonportable_paths(self):
        for path in ("../escape", "root/../../escape", "/absolute", "C:/drive", "a\\b", "a//b", "a/./b", "a\nfile"):
            for kind in ("tar", "zip"):
                with self.subTest(path=path, kind=kind), self.assertRaises(ValueError):
                    data = tar_bytes([(path, b"bad")]) if kind == "tar" else zip_bytes([(path, b"bad", stat.S_IFREG | 0o644)])
                    archive.import_archive(self.tree, io.BytesIO(data))
        self.assertFalse((self.root.parent / "escape").exists())

    def test_ubuntu_usr_merge_and_absolute_symlinks_stay_in_guest(self):
        self.import_tar([("bin", "usr/bin", "symlink"), ("usr/bin/bash", b"shell"),
                         ("usr/bin/sh", "/bin/bash", "symlink")], prefix="rootfs")
        self.tree.validate()
        self.assertEqual(self.tree.resolved("rootfs/bin/sh"), "rootfs/usr/bin/bash")
        self.assertNotIn("rootfs/bin/bash", self.tree.files)
        self.assertEqual(self.tree.metadata()["symlinks"][0], {"path": "rootfs/bin", "target": "usr/bin"})

    def test_dpkg_multiarch_colon_filenames_are_preserved(self):
        self.import_tar([("var/lib/dpkg/info/libc6:arm64.list", b"metadata")], prefix="rootfs")
        self.assertIn("rootfs/var/lib/dpkg/info/libc6:arm64.list", self.tree.files)

    def test_reject_symlink_escape(self):
        for path, target, prefix in (("link", "../../outside", "rootfs"),
                                     ("link", "/host", ""), ("link", "bad\\target", "")):
            with self.subTest(target=target), self.assertRaises(ValueError):
                self.import_tar([(path, target, "symlink")], prefix=prefix)

    def test_symlink_cycles_and_link_parent_are_rejected(self):
        self.import_tar([("a", "b", "symlink"), ("b", "a", "symlink")], prefix="rootfs")
        with self.assertRaisesRegex(ValueError, "cycle"):
            self.tree.validate()
        self.tree = archive.Tree(self.root)
        with self.assertRaisesRegex(ValueError, "parent"):
            self.import_tar([("a", "b", "symlink"), ("a/file", b"bad")], prefix="rootfs")

    def test_zip_symlink_uses_metadata_and_rejects_special_files(self):
        data = zip_bytes([("lib/real.so", b"library", stat.S_IFREG | 0o644),
                          ("lib/alias.so", b"real.so", stat.S_IFLNK | 0o777)])
        archive.import_archive(self.tree, io.BytesIO(data))
        self.assertEqual(self.tree.resolved("lib/alias.so"), "lib/real.so")
        self.assertNotIn("lib/alias.so", self.tree.files)
        with self.assertRaisesRegex(ValueError, "special ZIP"):
            archive.import_archive(self.tree, io.BytesIO(zip_bytes([("pipe", b"", stat.S_IFIFO | 0o600)])))

    def test_forward_and_chained_hardlinks_are_regular_copies(self):
        self.import_tar([("alias", "middle", "hardlink"), ("middle", "real", "hardlink"), ("real", b"bytes")], prefix="rootfs")
        self.assertEqual(self.tree.files["rootfs/alias"].blob.read_bytes(), b"bytes")
        self.assertEqual(self.tree.total, 15)
        self.assertEqual(self.tree.links, {})

    def test_hardlink_missing_cycle_symlink_and_cross_archive_are_rejected(self):
        cases = [[("a", "absent", "hardlink")],
                 [("a", "b", "hardlink"), ("b", "a", "hardlink")],
                 [("s", "real", "symlink"), ("a", "s", "hardlink"), ("real", b"data")]]
        for entries in cases:
            with self.subTest(entries=entries), tempfile.TemporaryDirectory() as scratch:
                with self.assertRaisesRegex(ValueError, "hardlink"):
                    archive.import_archive(archive.Tree(scratch), io.BytesIO(tar_bytes(entries)))
        self.import_tar([("real", b"data")])
        with self.assertRaisesRegex(ValueError, "hardlink"):
            self.import_tar([("alias", "real", "hardlink")])

    def test_duplicate_tar_members_and_output_collisions_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.import_tar([("file", b"one"), ("./file", b"two")])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.tree.add_bytes("file", b"again")

    def test_directory_cannot_replace_file_or_be_shadowed(self):
        self.tree.add_bytes("dir/file", b"x")
        with self.assertRaisesRegex(ValueError, "conflicting|directory"):
            self.tree.add_link("dir", "other", "")
        with self.assertRaisesRegex(ValueError, "parent"):
            self.tree.add_bytes("dir/file/child", b"x")

    def test_termux_prefix_relocation_preserves_share_and_licenses(self):
        prefix = archive.TERMUX_PREFIX
        self.import_tar([(prefix + "/lib/liba.so.1", b"lib"),
                         (prefix + "/lib/liba.so", "/" + prefix + "/lib/liba.so.1", "symlink"),
                         (prefix + "/share/doc/proot/copyright", b"license"),
                         (prefix + "/bin/unneeded", b"unused")], strip_prefix=prefix, termux=True)
        self.assertEqual(self.tree.links["lib/liba.so"], ("liba.so.1", ""))
        self.assertIn("share/doc/proot/copyright", self.tree.files)
        self.assertNotIn("bin/unneeded", self.tree.files)

    def test_device_nodes_only_skipped_in_rootfs_dev(self):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as output:
            item = tarfile.TarInfo("dev/null")
            item.type = tarfile.CHRTYPE
            output.addfile(item)
        archive.import_archive(self.tree, io.BytesIO(raw.getvalue()), prefix="rootfs")
        self.assertEqual(self.tree.skipped, ["rootfs/dev/null"])
        with self.assertRaisesRegex(ValueError, "special tar"):
            archive.import_archive(self.tree, io.BytesIO(raw.getvalue()))

    def test_limits_match_installer_and_include_links_metadata(self):
        self.assertEqual(archive.MAX_ZIP, 1024 ** 3)
        self.assertEqual(archive.MAX_TOTAL, 2 * 1024 ** 3)
        self.assertEqual(archive.MAX_MEMBERS, 100000)
        self.tree.add_bytes("file", b"four")
        with mock.patch.object(archive, "MAX_TOTAL", 4), self.assertRaisesRegex(ValueError, "size|expansion"):
            self.tree.write_zip(io.BytesIO(), b"{}")
        with mock.patch.object(archive, "MAX_MEMBERS", 1), self.assertRaisesRegex(ValueError, "entries|members"):
            self.tree.write_zip(io.BytesIO(), b"{}")
        with mock.patch.object(archive, "MAX_ZIP", 1), self.assertRaisesRegex(ValueError, "ZIP|compressed"):
            self.tree.write_zip(io.BytesIO(), b"{}")
        with mock.patch.object(archive, "MAX_METADATA", 1), self.assertRaisesRegex(ValueError, "metadata|runtime-links"):
            self.tree.write_zip(io.BytesIO(), b"{}")

    def test_size_and_member_limits_apply_during_import(self):
        with mock.patch.object(archive, "MAX_FILE", 2), self.assertRaisesRegex(ValueError, "size limit"):
            self.tree.add_bytes("oversize", b"abc")
        with mock.patch.object(archive, "MAX_MEMBERS", 1), self.assertRaisesRegex(ValueError, "members"):
            self.tree.add_bytes("dir/file", b"x")

    def test_zip_is_deterministic_sorted_and_not_native_symlinks(self):
        self.tree.add_bytes("z", b"last", 0o755)
        self.tree.add_bytes("a", b"first")
        self.tree.add_link("alias", "z", "")
        metadata = pack.json_bytes(self.tree.metadata())
        first, second = io.BytesIO(), io.BytesIO()
        self.tree.write_zip(first, metadata)
        self.tree.write_zip(second, metadata)
        self.assertEqual(first.getvalue(), second.getvalue())
        with zipfile.ZipFile(first) as output:
            self.assertEqual(output.namelist(), ["a", "z", "runtime-links.json"])
            for item in output.infolist():
                self.assertEqual(item.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(stat.S_IFMT(item.external_attr >> 16), stat.S_IFREG)
            self.assertEqual(output.getinfo("z").external_attr >> 16 & 0o777, 0o755)
            self.assertIsNone(output.testzip())

    def test_node_archive_root_checks_architecture_and_uniqueness(self):
        good = self.file("node.tar", tar_bytes([("node-v22.16.0-linux-arm64/bin/node", b"node")]))
        self.assertEqual(archive.node_root(good), ("node-v22.16.0-linux-arm64", "22.16.0"))
        for entries in [[("node-v22.16.0-linux-x64/bin/node", b"wrong")],
                        [("node-v22.16.0-linux-arm64/bin/node", b"one"), ("other/file", b"two")]]:
            with self.assertRaises(ValueError):
                archive.node_root(self.file("node.tar", tar_bytes(entries)))


class SourceTests(OfflineCase):
    def test_hash_validation_rejects_malformed_and_mismatched_digest(self):
        path = self.file("input", b"exact bytes")
        digest = hashlib.sha256(b"exact bytes").hexdigest()
        self.assertEqual(sources.verify(path, digest.upper())["sha256"], digest)
        for wrong in ("", "a" * 63, "z" * 64, "0" * 64):
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                sources.verify(path, wrong)

    def test_downloader_retries_only_bounded_transport_failures(self):
        downloader = sources.Downloader(self.root / "retry-cache")
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.geturl.return_value = "https://example.invalid/input"
        response.status = 200
        response.headers = {"Content-Length": "4"}
        response.read.side_effect = [b"data", b""]
        downloader.opener = mock.Mock()
        downloader.opener.open.side_effect = [TimeoutError("read timed out"), response]
        path, _ = downloader.get("https://example.invalid/input", "input", hashlib.sha256(b"data").hexdigest())
        self.assertEqual(path.read_bytes(), b"data")
        self.assertEqual(downloader.opener.open.call_count, 2)
        self.assertEqual(sorted(p.name for p in downloader.cache.iterdir()), ["input"])
        downloader.opener.open.reset_mock()
        downloader.opener.open.side_effect = TimeoutError("read timed out")
        with self.assertRaisesRegex(ValueError, "Download failed for missing"):
            downloader.get("https://example.invalid/missing", "missing")
        self.assertEqual(downloader.opener.open.call_count, 3)

    def test_downloader_cache_and_hash_failure_without_network(self):
        cache = self.root / "cache"
        downloader = sources.Downloader(cache)
        path = cache / "input"
        path.write_bytes(b"cached")
        digest = sources.sha256(path)
        self.assertEqual(downloader.get("https://example.invalid/input", "input", digest)[0], path)
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.geturl.return_value = "https://example.invalid/input"
        response.status = 200
        response.headers = {"Content-Length": "7"}
        response.read.side_effect = [b"changed", b""]
        downloader.opener = mock.Mock()
        downloader.opener.open.return_value = response
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            downloader.get("https://example.invalid/input", "input", "0" * 64)
        self.assertEqual(path.read_bytes(), b"cached")
        self.assertEqual(sorted(p.name for p in cache.iterdir()), ["input"])

    def test_https_rejects_credentials_fragments_and_http(self):
        for url in ("http://example.invalid/a", "https://user:pass@example.invalid/a", "https://example.invalid/a#fragment"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                sources.https_url(url)

    def test_checksums_and_debian_fields(self):
        digest = "a" * 64
        self.assertEqual(sources.checksums(f"{digest} *file.tar\n"), {"file.tar": digest})
        for value in (f"{digest} ../bad\n", f"{digest} file\n{digest} file\n", "not a checksum"):
            with self.assertRaises(ValueError):
                sources.checksums(value)
        record = sources.stanzas("Package: proot\nDepends: libtalloc (>= 2.4),\n libc\n\n")[0]
        self.assertEqual(sources.dependencies(record), [["libtalloc"], ["libc"]])
        with self.assertRaises(ValueError):
            sources.stanzas("Package: one\nPackage: two\n")

    def test_dependency_closure_alternatives_predepends_system_and_cycles(self):
        packages = {"proot": {"Pre-Depends": "liba:any (>= 1)", "Depends": "absent | libb, libc"},
                    "liba": {"Depends": "libb:aarch64"}, "libb": {"Depends": "liba"}, "unused": {}}
        self.assertEqual(set(sources.dependency_closure(packages)), {"proot", "liba", "libb"})
        with self.assertRaisesRegex(ValueError, "alternatives"):
            sources.dependency_closure({"proot": {"Depends": "missing | unavailable"}})
        with self.assertRaisesRegex(ValueError, "missing Termux"):
            sources.dependency_closure({})

    def test_termux_index_selects_newest_of_multiple_published_versions(self):
        rows = [{"Package": "proot", "Version": version, "Architecture": "aarch64", "SHA256": version}
                for version in ("2.9", "2.10~rc1", "2.10", "1:1.0")]
        self.assertEqual(sources.select_packages(rows)["proot"]["Version"], "1:1.0")
        for older, newer in [("1.0~beta", "1.0"), ("1.0-2", "1.0-10"), ("2.9", "2.10"), ("1.0", "1.0+a")]:
            self.assertLess(sources.compare_versions(older, newer), 0)
            self.assertGreater(sources.compare_versions(newer, older), 0)
        self.assertEqual(sources.compare_versions("1.01", "1.1-0"), 0)
        with self.assertRaisesRegex(ValueError, "conflicting"):
            sources.select_packages([rows[-1], dict(rows[-1], SHA256="different")])

    def test_input_lock_replays_verified_archives_and_rejects_tampering(self):
        records = []
        for role in ("ubuntu", "node", "proot", "corresponding-source"):
            path = self.file(role + ".input", role.encode())
            records.append(dict(sources.verify(path, sources.sha256(path)), role=role))
        lock = self.file("input-lock.json", json.dumps({"version": 1, "platform": "linux-arm64", "inputs": records}).encode())
        result = sources.replay_inputs(lock, self.root)
        self.assertEqual(result["ubuntu"][0].name, "ubuntu.input")
        self.assertEqual(len(result["sources"]), 1)
        self.file("corresponding-source.input", b"tampered")
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            sources.replay_inputs(lock, self.root)

    def test_input_lock_rejects_paths_before_opening_archives(self):
        lock = self.file("unsafe-lock.json", json.dumps({"version": 1, "platform": "linux-arm64",
            "inputs": [{"file": "../escape", "role": "ubuntu", "sha256": "a" * 64, "size": 1}]}).encode())
        with mock.patch.object(sources, "verify") as verify, self.assertRaises(ValueError):
            sources.replay_inputs(lock, self.root)
        verify.assert_not_called()

    def test_parallel_ubuntu_sources_keep_independent_downloaders_and_order(self):
        parent = sources.Downloader(self.root / "parallel-cache")
        case, children = self, []
        payload = b"source"
        digest = hashlib.sha256(payload).hexdigest()
        class Child:
            def __init__(self, *args):
                self.records = []
                children.append(self)
            def text(self, url, name):
                parsed = urllib.parse.urlsplit(url)
                if "getPublishedSources" in parsed.query:
                    package = urllib.parse.parse_qs(parsed.query)["source_name"][0]
                    return json.dumps({"entries": [{"source_package_name": package, "source_package_version": "1",
                        "distro_series_link": "https://api.launchpad.net/1.0/ubuntu/noble",
                        "self_link": "https://api.launchpad.net/1.0/ubuntu/+archive/primary/+sourcepub/" + package}]}), {}
                package = parsed.path.rsplit("/", 1)[-1]
                return json.dumps([{"url": "https://launchpad.net/" + package + ".tar", "size": len(payload), "sha256": digest}]), {}
            def get(self, url, name, **kwargs):
                record = {"file": name}
                self.records.append(record)
                return case.file(name, payload), record
        with mock.patch.object(sources, "Downloader", Child):
            result = sources.fetch_ubuntu_sources(parent, [("z-package", "1"), ("a-package", "1")])
        self.assertEqual(len(children), 2)
        self.assertEqual([record["package"] for _, record in result], ["z-package", "a-package"])
        self.assertEqual([record["package"] for record in parent.records], ["z-package", "a-package"])

    def test_ubuntu_binary_status_identifies_exact_source_version(self):
        status = ("Package: libexample1\nStatus: install ok installed\nVersion: 2:1.0-1ubuntu1\n"
                  "Source: example (2:1.0-1)\n\nPackage: bash\nStatus: install ok installed\nVersion: 5.2-1\n\n")
        image = self.file("ubuntu.tar", tar_bytes([("var/lib/dpkg/status", status.encode())]))
        self.assertEqual(sources.ubuntu_source_packages(image), [("bash", "5.2-1"), ("example", "2:1.0-1")])

    def test_launchpad_source_file_metadata_uses_actual_url_sha256_size_fields(self):
        payload = b"source archive"
        digest = hashlib.sha256(payload).hexdigest()
        publication = "https://api.launchpad.net/1.0/ubuntu/+archive/primary/+sourcepub/123"
        download_url = "https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/example/1.0/example_1.0.orig.tar.xz"
        downloader = mock.Mock()
        downloader.text.side_effect = [(json.dumps({"entries": [{"source_package_name": "example",
            "source_package_version": "1.0", "distro_series_link": "https://api.launchpad.net/1.0/ubuntu/noble",
            "self_link": publication}]}), {}), (json.dumps([{"url": download_url, "sha256": digest, "size": len(payload)}]), {})]
        downloader.get.return_value = (self.file("example.tar.xz", payload), {})
        result = sources.fetch_ubuntu_sources(downloader, [("example", "1.0")])
        self.assertEqual(len(result), 1)
        self.assertIn("include_meta=true", downloader.text.call_args_list[1].args[0])
        self.assertEqual(downloader.get.call_args.args[0], download_url)
        self.assertEqual(downloader.get.call_args.kwargs["expected"], digest)
        self.assertEqual(downloader.get.call_args.kwargs["size"], len(payload))

    def test_launchpad_missing_hash_is_rejected_not_invented(self):
        downloader = mock.Mock()
        downloader.text.side_effect = [(json.dumps({"entries": [{"source_package_name": "example",
            "source_package_version": "1", "distro_series_link": "https://api.launchpad.net/1.0/ubuntu/noble",
            "self_link": "https://api.launchpad.net/1.0/ubuntu/+archive/primary/+sourcepub/1"}]}), {}),
            (json.dumps([{"url": "https://launchpad.net/example.tar.xz", "size": 10}]), {})]
        with self.assertRaisesRegex(ValueError, "metadata"):
            sources.fetch_ubuntu_sources(downloader, [("example", "1")])
        downloader.get.assert_not_called()


class DebAndPayloadTests(OfflineCase):
    def minimal_tree(self, needed=("libc.so",), library=None):
        for path, data, mode in [("rootfs/usr/lib/os-release", b"ID=ubuntu\n", 0o644),
                                 ("rootfs/usr/bin/bash", b"shell", 0o755),
                                 ("rootfs/opt/pideck/node/bin/node", aarch64_elf(), 0o755),
                                 ("rootfs/opt/pideck/node/bin/npm", b"npm", 0o755),
                                 ("bin/proot", aarch64_elf(needed), 0o755),
                                 ("libexec/proot/loader", aarch64_elf(), 0o755)]:
            self.tree.add_bytes(path, data, mode)
        self.tree.add_link("rootfs/bin", "usr/bin", "rootfs")
        if library:
            self.tree.add_bytes("lib/" + library, aarch64_elf())

    def test_elf_parses_static_and_needed_without_execution(self):
        path = self.file("elf", aarch64_elf())
        self.assertEqual(pack.elf(path, "test"), [])
        path.write_bytes(aarch64_elf(["libc.so", "libtalloc.so.2"]))
        self.assertEqual(pack.elf(path, "test"), ["libc.so", "libtalloc.so.2"])
        data = bytearray(path.read_bytes())
        struct.pack_into("<H", data, 18, 62)
        path.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "AArch64"):
            pack.elf(path, "test")

    def test_truncated_elf_headers_and_segments_rejected(self):
        for data in (b"\x7fELF", aarch64_elf(["libc.so"])[:-5]):
            with self.subTest(size=len(data)), self.assertRaises(ValueError):
                pack.elf(self.file("bad-elf", data), "test")

    def test_required_usr_bin_shell_and_android_system_libraries(self):
        self.minimal_tree()
        pack.validate_payload(self.tree)
        self.assertNotIn("rootfs/bin/bash", self.tree.files)

    def test_missing_transitive_elf_library_and_dangling_alias_rejected(self):
        self.minimal_tree(["libtalloc.so.2"], "libtalloc.so.2")
        pack.validate_payload(self.tree)
        self.tree.files["libtalloc-placeholder"] = self.tree.files["lib/libtalloc.so.2"]
        self.tree.files.pop("lib/libtalloc.so.2")
        self.tree.add_link("lib/libtalloc.so.2", "absent.so", "")
        with self.assertRaisesRegex(ValueError, "missing Android-side ELF"):
            pack.validate_payload(self.tree)

    def test_missing_library_needed_by_library_rejected(self):
        self.minimal_tree(["libtalloc.so.2"])
        self.tree.add_bytes("lib/libtalloc.so.2", aarch64_elf(["libmissing.so"]))
        with self.assertRaisesRegex(ValueError, "libmissing.so"):
            pack.validate_payload(self.tree)

    def test_deb_envelope_control_and_payload(self):
        control = "Package: proot\nVersion: 1\nArchitecture: aarch64\n"
        data = deb_bytes(control, [(archive.TERMUX_PREFIX + "/bin/proot", aarch64_elf())])
        parsed, payload = archive.read_deb(self.file("proot.deb", data))
        self.assertEqual(parsed, control)
        with tarfile.open(fileobj=io.BytesIO(payload)) as members:
            self.assertEqual(members.getnames(), [archive.TERMUX_PREFIX + "/bin/proot"])
        for invalid in (data[:-1], b"not ar", ar_bytes([("debian-binary", b"1.0\n")]),
                        ar_bytes([("debian-binary", b"2.0\n"), ("debian-binary", b"2.0\n")])):
            with self.assertRaises(ValueError):
                archive.read_deb(self.file("bad.deb", invalid))

    def test_add_debs_rejects_missing_extra_and_wrong_architecture_packages(self):
        proot = self.file("proot.deb", deb_bytes("Package: proot\nVersion: 1\nArchitecture: aarch64\nDepends: liba\n", []))
        inputs = {"proot": (proot, {}), "libraries": []}
        with self.assertRaisesRegex(ValueError, "alternatives"):
            pack.add_debs(self.tree, inputs)
        self.tree = archive.Tree(self.root)
        extra = self.file("extra.deb", deb_bytes("Package: other\nVersion: 1\nArchitecture: aarch64\n", []))
        proot.write_bytes(deb_bytes("Package: proot\nVersion: 1\nArchitecture: aarch64\n", []))
        inputs["libraries"] = [(extra, {})]
        with self.assertRaisesRegex(ValueError, "exactly"):
            pack.add_debs(self.tree, inputs)
        self.tree = archive.Tree(self.root)
        proot.write_bytes(deb_bytes("Package: proot\nVersion: 1\nArchitecture: arm64\n", []))
        with self.assertRaisesRegex(ValueError, "aarch64"):
            pack.add_debs(self.tree, inputs)


class BuildTests(OfflineCase):
    def inputs(self):
        host = self.file("host", aarch64_elf())
        extension = self.file("phone.mjs", b"export {};\n")
        ubuntu = self.file("ubuntu.tar", tar_bytes([("usr/lib/os-release", b"ID=ubuntu\n"),
            ("usr/bin/bash", b"shell"), ("bin", "usr/bin", "symlink")]))
        node = self.file("node.tar", tar_bytes([("node-v22.16.0-linux-arm64/bin/node", aarch64_elf()),
            ("node-v22.16.0-linux-arm64/bin/npm", "../lib/npm.js", "symlink"),
            ("node-v22.16.0-linux-arm64/lib/npm.js", b"npm"), ("node-v22.16.0-linux-arm64/LICENSE", b"license")]))
        proot = self.file("proot.deb", deb_bytes("Package: proot\nVersion: 1\nArchitecture: aarch64\n", [
            (archive.TERMUX_PREFIX + "/bin/proot", aarch64_elf(["libc.so"])),
            (archive.TERMUX_PREFIX + "/libexec/proot/loader", aarch64_elf()),
            (archive.TERMUX_PREFIX + "/share/doc/proot/copyright", b"license")]))
        arguments = ["--host", str(host), "--phone-extension", str(extension), "--release", "test-runtime",
                     "--url", "https://example.invalid/test-runtime/" + pack.ZIP_NAME, "--output", str(self.root / "out")]
        for name, path in (("ubuntu", ubuntu), ("node", node), ("proot", proot)):
            arguments += ["--" + name, str(path), "--" + name + "-sha256", sources.sha256(path)]
        return pack.parser().parse_args(arguments)

    def test_offline_build_manifest_notices_mounts_and_determinism(self):
        args = self.inputs()
        first = pack.build(args)
        output = args.output / pack.ZIP_NAME
        first_bytes = output.read_bytes()
        self.assertEqual(first["sha256"], sources.sha256(output))
        self.assertEqual(first["size"], len(first_bytes))
        with zipfile.ZipFile(output) as bundle:
            self.assertIn("licenses/PiDeck-Runtime-NOTICES.md", bundle.namelist())
            self.assertIn("share/doc/proot/copyright", bundle.namelist())
            self.assertIn("licenses/termux/proot/control", bundle.namelist())
            config = json.loads(bundle.read("rootfs/opt/pideck/runtime-config.json"))
            self.assertEqual(config["persistentMounts"], [
                {"name": "data", "guest": "/home/pideck/.local/share/pideck"},
                {"name": "workspace", "guest": "/home/pideck/workspace"}])
            links = json.loads(bundle.read("runtime-links.json"))
            self.assertIn({"path": "rootfs/bin", "target": "usr/bin"}, links["symlinks"])
            self.assertIn("rootfs/usr/bin/bash", links["executables"])
        self.assertTrue((args.output / "LICENSES.md").is_file())
        self.assertTrue((args.output / "runtime-sources.json").is_file())
        self.assertEqual(pack.build(args), first)
        self.assertEqual(output.read_bytes(), first_bytes)

    def test_bundle_checksums_exclude_private_keys_and_stale_apks(self):
        args = self.inputs()
        args.output.mkdir()
        (args.output / "PiDeck-Runtime-debug.keystore").write_bytes(b"private-key")
        (args.output / "old.apk").write_bytes(b"old-apk")
        pack.build(args)
        sums = (args.output / "SHA256SUMS").read_text()
        self.assertNotIn("keystore", sums)
        self.assertNotIn("old.apk", sums)
        self.assertIn(pack.ZIP_NAME, sums)

    def test_verified_corresponding_source_bytes_and_records_are_retained(self):
        args = self.inputs()
        fetched = pack.checked_inputs(args)
        source = self.file("source.tar.xz", b"real synthetic source bytes")
        record = dict(sources.verify(source, sources.sha256(source)), role="corresponding-source",
                      url="https://example.invalid/source.tar.xz")
        fetched["sources"] = [(source, record)]
        fetched["records"].append(record)
        with mock.patch.object(pack, "checked_inputs", return_value=fetched):
            pack.build(args)
        self.assertEqual((args.output / "sources" / source.name).read_bytes(), source.read_bytes())
        records = json.loads((args.output / "runtime-sources.json").read_bytes())["sources"]
        self.assertIn(record, records)
        sums = (args.output / "SHA256SUMS").read_text()
        self.assertIn(f"{record['sha256']}  sources/{source.name}\n", sums)

    def test_bad_input_hash_rejected_before_archive_parse(self):
        args = self.inputs()
        args.ubuntu_sha256 = "0" * 64
        with mock.patch.object(pack, "import_archive") as parse:
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                pack.build(args)
            parse.assert_not_called()

    def test_lock_pi_version_and_manual_release_url(self):
        args = self.inputs()
        args.pi_version = "latest"
        with self.assertRaisesRegex(ValueError, "locks"):
            pack.build(args)
        for url in ("http://example.invalid/" + pack.ZIP_NAME, "https://example.invalid/other.zip",
                    "https://example.invalid/" + pack.ZIP_NAME + "?token=x"):
            with self.assertRaises(ValueError):
                pack.bundle_url(url)

    def test_installer_path_version_and_success_marker_order(self):
        script = (pack.RUNTIME / "install.sh").read_text(encoding="utf-8")
        self.assertIn("readonly PI_VERSION=1.6.1", script)
        self.assertIn("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", script)
        self.assertIn("set -Eeuo pipefail", script)
        self.assertNotRegex(script, r"(?m)^\s*exec\s")
        self.assertLess(script.index('"$NODE_PREFIX/bin/pi" --version'), script.index('mv -f -- "$marker_tmp" "$MARKER"'))


if __name__ == "__main__":
    unittest.main()
