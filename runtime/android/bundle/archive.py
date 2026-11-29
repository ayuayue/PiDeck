"""Untrusted archives become a virtual tree; never extract a member to its name."""

import io
import os
import posixpath
import re
import shutil
import stat
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path

MAX_FILE = 1024 * 1024 * 1024
MAX_TOTAL = 2 * MAX_FILE
MAX_ZIP = MAX_FILE
MAX_METADATA = 2 * 1024 * 1024
MAX_MEMBERS = 100000
TERMUX_PREFIX = "data/data/com.termux/files/usr"


def canonical(name, directory=False):
    if not isinstance(name, str) or any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise ValueError(f"invalid archive path: {name!r}")
    if "\\" in name or re.match(r"^[A-Za-z]:", name) or name.startswith("/"):
        raise ValueError(f"absolute/non-portable archive path: {name!r}")
    while name.startswith("./"):
        name = name[2:]
    if directory:
        name = name.rstrip("/")
        if name in ("", "."):
            return ""
    if not name or any(p in ("", ".", "..") for p in name.split("/")):
        raise ValueError(f"non-canonical archive path: {name!r}")
    if len(name.encode("utf-8")) > 4096:
        raise ValueError("archive path exceeds 4096 bytes")
    return name


def parents(name):
    parts = name.split("/")
    return ("/".join(parts[:i]) for i in range(1, len(parts)))


def link_destination(path, target, scope):
    if not target or "\\" in target or re.match(r"^[A-Za-z]:", target) or any(ord(c) < 32 for c in target):
        raise ValueError(f"invalid symlink target: {path} -> {target!r}")
    if target.startswith("/"):
        if scope != "rootfs":
            raise ValueError(f"absolute link outside rootfs: {path} -> {target}")
        pieces = [scope]
    else:
        pieces = path.split("/")[:-1]
    floor = 1 if scope else 0
    for piece in target.split("/"):
        if piece in ("", "."):
            continue
        if piece == "..":
            if len(pieces) <= floor:
                raise ValueError(f"symlink escapes {scope or 'bundle'}: {path} -> {target}")
            pieces.pop()
        else:
            pieces.append(piece)
    if scope and (not pieces or pieces[0] != scope):
        raise ValueError(f"symlink escapes {scope}: {path}")
    return "/".join(pieces)


@dataclass(frozen=True)
class File:
    blob: Path
    mode: int
    size: int


class Tree:
    def __init__(self, scratch):
        self.scratch = Path(scratch)
        self.files = {}
        self.links = {}
        self.dirs = set()
        self.total = 0
        self.skipped = []

    def reserve(self, path, directory=False):
        if canonical(path, directory) != path:
            raise ValueError(f"non-canonical output path: {path}")
        if path in self.files or path in self.links or (path in self.dirs and not directory):
            raise ValueError(f"duplicate/conflicting output path: {path}")
        if any(p in self.files or p in self.links for p in parents(path)):
            raise ValueError(f"member has file/symlink parent: {path}")
        if not directory and any(p.startswith(path + "/") for p in self.dirs):
            raise ValueError(f"member replaces directory: {path}")
        self.dirs.update(parents(path))
        if directory:
            self.dirs.add(path)
        if len(self.files) + len(self.links) + len(self.dirs) + (0 if directory else 1) > MAX_MEMBERS:
            raise ValueError("too many archive members")

    def add_file(self, path, stream, size, mode=0o644):
        self.reserve(path)
        if size < 0 or size > MAX_FILE or self.total + size > MAX_TOTAL:
            raise ValueError(f"archive size limit exceeded: {path}")
        remaining = size
        with tempfile.NamedTemporaryFile(dir=self.scratch, prefix="blob-", delete=False) as output:
            blob = Path(output.name)
            while remaining:
                chunk = stream.read(min(1024 * 1024, remaining))
                if not chunk:
                    raise ValueError(f"truncated archive member: {path}")
                output.write(chunk)
                remaining -= len(chunk)
            if stream.read(1):
                raise ValueError(f"archive member larger than declared: {path}")
        self.files[path] = File(blob, 0o755 if mode & 0o111 else 0o644, size)
        self.total += size

    def add_bytes(self, path, data, mode=0o644):
        self.add_file(path, io.BytesIO(data), len(data), mode)

    def add_path(self, path, source, mode=0o644):
        with Path(source).open("rb") as stream:
            self.add_file(path, stream, os.fstat(stream.fileno()).st_size, mode)

    def add_link(self, path, target, scope):
        self.reserve(path)
        link_destination(path, target, scope)
        self.links[path] = (target, scope)

    def alias(self, path, source):
        self.reserve(path)
        file = self.files[source]
        if self.total + file.size > MAX_TOTAL:
            raise ValueError("hardlinks exceed total size limit")
        self.files[path] = file
        self.total += file.size

    def resolved(self, path):
        """Resolve metadata links only, including links in target ancestors."""
        pending = path.split("/")
        result = []
        visited = set()
        while pending:
            part = pending.pop(0)
            if part in ("", "."):
                continue
            if part == "..":
                floor = 1 if result and result[0] == "rootfs" else 0
                if len(result) <= floor:
                    raise ValueError(f"link chain escapes bundle: {path}")
                result.pop()
                continue
            result.append(part)
            current = "/".join(result)
            if current in self.links:
                state = (current, tuple(pending))
                if state in visited or len(visited) > 128:
                    raise ValueError(f"symlink cycle: {path}")
                visited.add(state)
                target, scope = self.links[current]
                link_destination(current, target, scope)
                result.pop()
                if target.startswith("/"):
                    result = ["rootfs"]
                pending = target.split("/") + pending
        return "/".join(result)

    def validate(self):
        for path in list(self.files) + list(self.links) + list(self.dirs):
            if any(p in self.files or p in self.links for p in parents(path)):
                raise ValueError(f"member has file/symlink parent: {path}")
        for path in self.links:
            resolved = self.resolved(path)
            if self.links[path][1] == "rootfs" and resolved != "rootfs" and not resolved.startswith("rootfs/"):
                raise ValueError(f"link chain escapes rootfs: {path}")

    def metadata(self):
        self.validate()
        return {"version": 1,
                "symlinks": [{"path": p, "target": self.links[p][0]} for p in sorted(self.links)],
                "executables": sorted(p for p, f in self.files.items() if f.mode & 0o111)}

    def write_zip(self, output, metadata):
        if len(metadata) > MAX_METADATA:
            raise ValueError("runtime-links metadata exceeds size limit")
        if self.total + len(metadata) > MAX_TOTAL:
            raise ValueError("runtime expansion size limit exceeded")
        if len(self.files) + 1 > MAX_MEMBERS:
            raise ValueError("runtime ZIP contains too many entries")
        def info(name, mode):
            item = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.compress_type = zipfile.ZIP_DEFLATED
            item.external_attr = (stat.S_IFREG | mode) << 16
            return item
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for path, file in sorted(self.files.items()):
                with archive.open(info(path, file.mode), "w", force_zip64=True) as dest:
                    with file.blob.open("rb") as source:
                        shutil.copyfileobj(source, dest, 1024 * 1024)
            archive.writestr(info("runtime-links.json", 0o644), metadata)
        compressed_size = output.tell() if hasattr(output, "tell") else Path(output).stat().st_size
        if compressed_size > MAX_ZIP:
            raise ValueError("compressed runtime ZIP exceeds size limit")


def _mapped(name, prefix, strip_prefix):
    if strip_prefix:
        if name == strip_prefix:
            return ""
        if not name.startswith(strip_prefix + "/"):
            raise ValueError(f"unexpected archive root: {name}; expected {strip_prefix}")
        name = name[len(strip_prefix) + 1:]
    return "/".join(p for p in (prefix, name) if p)


def import_archive(tree, source, prefix="", strip_prefix="", termux=False):
    """Tar hardlinks resolve only to regular members of this same input."""
    seen, hardlinks, regular = set(), {}, {}
    scope = "rootfs" if prefix.startswith("rootfs") else ""

    def prepare(raw, directory):
        name = canonical(raw, directory)
        if not name:
            return None
        if name in seen:
            raise ValueError(f"duplicate archive member: {name}")
        seen.add(name)
        if len(seen) > MAX_MEMBERS:
            raise ValueError("too many archive members")
        if directory and strip_prefix and strip_prefix.startswith(name + "/"):
            return ""
        path = _mapped(name, prefix, strip_prefix)
        if termux and path and not (path == "bin" or path == "bin/proot" or path == "lib" or
                                    path.startswith("lib/") or path in ("libexec", "libexec/proot") or
                                    path.startswith("libexec/proot/") or path == "share" or
                                    path.startswith("share/")):
            return None
        return path

    def add_link(path, target):
        if termux and target.startswith("/" + TERMUX_PREFIX + "/"):
            target = posixpath.relpath(target[len(TERMUX_PREFIX) + 2:], posixpath.dirname(path))
        tree.add_link(path, target, scope)

    def add_hardlinks():
        def resolve(path, visiting):
            if path in regular:
                return regular[path]
            if path not in hardlinks or path in visiting:
                raise ValueError(f"hardlink target is missing, non-regular or cyclic: {path}")
            return resolve(hardlinks[path], visiting | {path})
        for path in sorted(hardlinks):
            tree.alias(path, resolve(path, set()))

    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as archive:
            for member in archive.infolist():
                path = prepare(member.orig_filename, member.is_dir())
                mode = member.external_attr >> 16
                kind = stat.S_IFMT(mode)
                if member.flag_bits & 1:
                    raise ValueError("encrypted ZIP inputs are unsupported")
                if kind not in (0, stat.S_IFREG, stat.S_IFDIR, stat.S_IFLNK):
                    raise ValueError(f"special ZIP member: {member.filename}")
                if path is None or path == "":
                    continue
                if member.is_dir():
                    tree.reserve(path, True)
                elif kind == stat.S_IFLNK:
                    if member.file_size > 4096:
                        raise ValueError("symlink target too long")
                    add_link(path, archive.read(member).decode("utf-8"))
                else:
                    with archive.open(member) as stream:
                        tree.add_file(path, stream, member.file_size, mode or 0o644)
        return
    # is_zipfile seeks on file-like objects; rewind before trying the tar parser.
    if hasattr(source, "seek"):
        source.seek(0)
    # Seekable tar supports gzip, xz, bz2, and uncompressed inputs with stdlib only.
    with tarfile.open(fileobj=source if hasattr(source, "read") else None,
                      name=None if hasattr(source, "read") else source, mode="r:*") as archive:
        for member in archive:
            path = prepare(member.name, member.isdir())
            if path is None or path == "":
                continue
            if member.isdir():
                tree.reserve(path, True)
            elif member.isfile():
                with archive.extractfile(member) as stream:
                    tree.add_file(path, stream, member.size, member.mode)
                regular[path] = path
            elif member.issym():
                add_link(path, member.linkname)
            elif member.islnk():
                target = canonical(member.linkname)
                hardlinks[path] = _mapped(target, prefix, strip_prefix)
            elif prefix == "rootfs" and path.startswith("rootfs/dev/") and (member.isdev() or member.isfifo()):
                tree.skipped.append(path)  # Android /dev is bound by the runner, never mknod.
            else:
                raise ValueError(f"special tar member: {member.name}")
    add_hardlinks()


def node_root(source):
    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as archive:
            names = [x.orig_filename for x in archive.infolist()]
    else:
        with tarfile.open(source, "r:*") as archive:
            names = [m.name for m in archive]
    roots = {canonical(n, True).split("/")[0] for n in names if canonical(n, True)}
    if len(roots) != 1:
        raise ValueError("Node archive must have exactly one node-vVERSION-linux-arm64 root")
    root = roots.pop()
    match = re.fullmatch(r"node-v(\d+\.\d+\.\d+)-linux-arm64", root)
    if not match:
        raise ValueError(f"not a Node linux-arm64 archive: {root}")
    return root, match[1]


def read_deb(path):
    """Parse the real ar/deb envelope without invoking dpkg/ar or executing scripts."""
    members = {}
    with Path(path).open("rb") as source:
        if source.read(8) != b"!<arch>\n":
            raise ValueError(f"not a Debian ar archive: {path}")
        while header := source.read(60):
            if len(header) != 60 or header[58:] != b"`\n":
                raise ValueError("invalid/truncated Debian ar header")
            name = header[:16].decode("ascii").strip().rstrip("/")
            canonical(name)
            if name in members:
                raise ValueError(f"duplicate Debian ar member: {name}")
            size = int(header[48:58].strip())
            if size < 0 or size > 128 * 1024 * 1024:
                raise ValueError("Debian member size exceeds limit")
            data = source.read(size)
            if len(data) != size or (size % 2 and source.read(1) != b"\n"):
                raise ValueError("truncated Debian ar member")
            members[name] = data
    if members.pop("debian-binary", None) != b"2.0\n":
        raise ValueError("Debian archive requires debian-binary 2.0")
    controls = [n for n in members if n.startswith("control.tar")]
    payloads = [n for n in members if n.startswith("data.tar")]
    if len(controls) != 1 or len(payloads) != 1 or len(members) != 2:
        raise ValueError("Debian archive requires exactly one control.tar and data.tar")
    with tarfile.open(fileobj=io.BytesIO(members[controls[0]]), mode="r:*") as archive:
        control = None
        seen = set()
        for member in archive:
            name = canonical(member.name, member.isdir())
            if name in seen:
                raise ValueError(f"duplicate control tar member: {name}")
            seen.add(name)
            if member.size > 4 * 1024 * 1024 or not (member.isdir() or member.isfile()):
                raise ValueError("invalid Debian control member")
            if name == "control" and member.isfile():
                control = archive.extractfile(member).read().decode("utf-8")
    if control is None:
        raise ValueError("Debian control file missing")
    return control, members[payloads[0]]
