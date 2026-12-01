"""Official-input acquisition with bounded HTTPS, hashes, and replayable records."""

import bz2
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
import lzma
import os
import re
import sys
import tempfile
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .archive import canonical

UBUNTU = "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/"
NODE = "https://nodejs.org/dist/"
TERMUX = "https://packages.termux.dev/apt/termux-main/"
TERMUX_DIST = TERMUX + "dists/stable/"
SYSTEM_PACKAGES = frozenset({"libc", "libdl", "libm", "liblog", "libandroid", "libpthread"})


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as source:
        while block := source.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def checked_hash(value):
    if not re.fullmatch(r"[0-9a-fA-F]{64}", value or ""):
        raise ValueError("SHA-256 must be exactly 64 hexadecimal characters")
    return value.lower()


def verify(path, expected):
    path = Path(path)
    expected = checked_hash(expected)
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"input must be a regular file: {path}")
    actual = sha256(path)
    if actual != expected:
        raise ValueError(f"SHA-256 mismatch for {path.name}: expected {expected}, got {actual}")
    return {"file": path.name, "sha256": actual, "size": path.stat().st_size}


def https_url(url):
    parsed = urllib.parse.urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or
            parsed.fragment or any(ord(c) < 33 for c in url)):
        raise ValueError(f"HTTPS URL without credentials/fragment required: {url!r}")
    return url


class HTTPSRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        https_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Downloader:
    def __init__(self, cache, proxy=None, timeout=30, deadline=600):
        self.cache = Path(cache)
        self.cache.mkdir(parents=True, exist_ok=True)
        if self.cache.is_symlink():
            raise ValueError("download cache cannot be a symlink")
        # A per-call proxy; never edits environment variables or system configuration.
        handlers = [HTTPSRedirect()]
        if proxy:
            handlers.append(urllib.request.ProxyHandler({"https": proxy, "http": proxy}))
        self.opener = urllib.request.build_opener(*handlers)
        self.proxy = proxy
        self.timeout, self.deadline = timeout, deadline
        self.records = []

    def get(self, url, name, expected=None, size=None, cap=1024 * 1024 * 1024, role="input"):
        https_url(url)
        if canonical(name) != name or "/" in name:
            raise ValueError("download cache name must be a canonical basename")
        if expected is not None:
            expected = checked_hash(expected)
        destination = self.cache / name
        if destination.is_symlink():
            raise ValueError(f"refusing symlink cache entry: {name}")
        cached = (expected is not None and destination.is_file() and
                  destination.stat().st_size <= cap and sha256(destination) == expected and
                  (size is None or destination.stat().st_size == size))
        if not cached:
            print(f"Fetching {name}", file=sys.stderr, flush=True)
            temporary = None
            started = time.monotonic()
            for attempt in range(3):
                try:
                    request = urllib.request.Request(url, headers={"User-Agent": "PiDeck-runtime-builder/1"})
                    with self.opener.open(request, timeout=self.timeout) as response:
                        https_url(response.geturl())
                        if response.status != 200:
                            raise ValueError(f"unexpected HTTP status {response.status}: {url}")
                        length = response.headers.get("Content-Length")
                        if length is not None and (int(length) < 0 or int(length) > cap):
                            raise ValueError(f"download size limit exceeded: {url}")
                        with tempfile.NamedTemporaryFile(dir=self.cache, prefix=".download-", delete=False) as stream:
                            temporary = Path(stream.name)
                            total, digest = 0, hashlib.sha256()
                            while block := response.read(1024 * 1024):
                                total += len(block)
                                if total > cap or time.monotonic() - started > self.deadline:
                                    raise ValueError(f"download size/time limit exceeded: {url}")
                                digest.update(block)
                                stream.write(block)
                            stream.flush()
                            os.fsync(stream.fileno())
                        if total == 0 or (length is not None and total != int(length)):
                            raise ValueError(f"empty/truncated download: {url}")
                        if size is not None and total != size:
                            raise ValueError(f"download size mismatch: {url}")
                        if expected is not None and digest.hexdigest() != expected:
                            raise ValueError(f"SHA-256 mismatch downloading {url}")
                    temporary.replace(destination)
                    break
                except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                    retryable = not isinstance(error, urllib.error.HTTPError) or error.code in (429, 502, 503, 504)
                    if not retryable or attempt == 2 or time.monotonic() - started >= self.deadline:
                        raise ValueError(f"Download failed for {name}: {error}") from error
                    print(f"Retrying {name} after a transport failure", file=sys.stderr, flush=True)
                finally:
                    if temporary is not None:
                        temporary.unlink(missing_ok=True)
        record = {"file": name, "url": url, "sha256": sha256(destination),
                  "size": destination.stat().st_size, "role": role}
        self.records.append(record)
        return destination, record

    def text(self, url, name, cap=8 * 1024 * 1024):
        path, record = self.get(url, name, cap=cap, role="metadata")
        return path.read_text(encoding="utf-8"), record


def checksums(text):
    result = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"([0-9a-fA-F]{64})\s+[* ]?(.+)", line)
        if not match:
            raise ValueError("malformed official SHA-256 list")
        digest, name = match.groups()
        canonical(name)
        if name in result:
            raise ValueError(f"duplicate checksum entry: {name}")
        result[name] = digest.lower()
    return result


def stanzas(text):
    records = []
    for block in re.split(r"\n\s*\n", text.strip()):
        result, key = {}, None
        for line in block.splitlines():
            if line.startswith((" ", "\t")):
                if key is None:
                    raise ValueError("orphan continuation in Debian metadata")
                result[key] += "\n" + line[1:]
            else:
                key, separator, value = line.partition(":")
                if not separator or key in result:
                    raise ValueError("malformed/duplicate Debian metadata field")
                result[key] = value.strip()
        if result:
            records.append(result)
    return records


def dependencies(record):
    groups = ",".join(filter(None, [record.get("Pre-Depends", ""), record.get("Depends", "")]))
    result = []
    for group in filter(str.strip, groups.split(",")):
        alternatives = []
        for value in group.split("|"):
            match = re.fullmatch(r"\s*([a-z0-9][a-z0-9+.-]*)(?::(?:any|aarch64))?(?:\s*\([^()]+\))?\s*", value)
            if not match:
                raise ValueError(f"unsupported dependency expression: {value}")
            alternatives.append(match[1])
        result.append(alternatives)
    return result


def dependency_closure(packages, root="proot"):
    selected, pending = {}, [root]
    while pending:
        name = pending.pop()
        if name in SYSTEM_PACKAGES or name in selected:
            continue
        if name not in packages:
            raise ValueError(f"missing Termux dependency: {name}")
        record = packages[name]
        selected[name] = record
        for alternatives in dependencies(record):
            candidate = next((p for p in alternatives if p in packages or p in SYSTEM_PACKAGES), None)
            if candidate is None:
                raise ValueError(f"unavailable Termux dependency alternatives: {alternatives}")
            pending.append(candidate)
    return selected


def compare_versions(left, right):
    """Debian Policy 5.6.12: epoch, upstream, then revision; tilde precedes end."""
    def split(value):
        if not re.fullmatch(r"(?:[0-9]+:)?[0-9][A-Za-z0-9.+:~\-]*", value):
            raise ValueError("invalid Debian version")
        epoch, separator, rest = value.partition(":")
        epoch, value = (int(epoch), rest) if separator else (0, value)
        upstream, separator, revision = value.rpartition("-")
        return epoch, upstream if separator else value, revision if separator else "0"
    def order(character):
        if character == "~": return -1
        if not character: return 0
        return ord(character) if character.isalpha() else ord(character) + 256
    def compare_part(a, b):
        while a or b:
            first, second = re.match(r"[^0-9]*", a)[0], re.match(r"[^0-9]*", b)[0]
            for i in range(max(len(first), len(second))):
                x, y = order(first[i:i+1]), order(second[i:i+1])
                if x != y: return (x > y) - (x < y)
            a, b = a[len(first):], b[len(second):]
            first, second = re.match(r"[0-9]*", a)[0], re.match(r"[0-9]*", b)[0]
            x, y = first.lstrip("0"), second.lstrip("0")
            if len(x) != len(y): return (len(x) > len(y)) - (len(x) < len(y))
            if x != y: return (x > y) - (x < y)
            a, b = a[len(first):], b[len(second):]
        return 0
    a, b = split(left), split(right)
    if a[0] != b[0]: return (a[0] > b[0]) - (a[0] < b[0])
    return compare_part(a[1], b[1]) or compare_part(a[2], b[2])


def select_packages(records):
    packages = {}
    for record in records:
        if record.get("Architecture") not in ("all", "aarch64"):
            continue
        name = record["Package"]
        old = packages.get(name)
        if old is None:
            packages[name] = record
            continue
        newer = compare_versions(record["Version"], old["Version"])
        if newer == 0 and record["Architecture"] == old["Architecture"] and record["SHA256"] != old["SHA256"]:
            raise ValueError(f"conflicting Termux package metadata: {name}")
        if newer > 0 or (newer == 0 and record["Architecture"] == "aarch64"):
            packages[name] = record
    return packages


def _assignment(text, name):
    match = re.search(r"^" + re.escape(name) + r"=(.*)$", text, re.MULTILINE)
    if not match:
        raise ValueError(f"Termux source recipe missing {name}")
    value = match[1].strip()
    if value[:1] in ("'", '"') and value[-1:] == value[:1]:
        value = value[1:-1]
    if not value or "\n" in value or value.startswith("("):
        raise ValueError(f"unsupported Termux recipe assignment: {name}")
    return value


def fetch_sources(downloader, selected):
    """Archive exact current recipes+patches and hashed corresponding upstream sources."""
    text, _ = downloader.text("https://api.github.com/repos/termux/termux-packages/commits/master",
                              "termux-commit.json", cap=4 * 1024 * 1024)
    commit = json.loads(text)["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("invalid Termux source commit")
    source_files = []
    snapshot, record = downloader.get(
        f"https://github.com/termux/termux-packages/archive/{commit}.tar.gz",
        f"termux-packages-{commit}.tar.gz", cap=128 * 1024 * 1024, role="build-recipes-and-patches")
    source_files.append((snapshot, record))
    for name, package in sorted(selected.items()):
        recipe, _ = downloader.text(
            f"https://raw.githubusercontent.com/termux/termux-packages/{commit}/packages/{name}/build.sh",
            f"termux-{name}-build.sh")
        version = _assignment(recipe, "TERMUX_PKG_VERSION")
        if package["Version"].split(":")[-1].split("-")[0] != version:
            raise ValueError(f"Termux recipe/package version race for {name}; retry with a coherent snapshot")
        url = _assignment(recipe, "TERMUX_PKG_SRCURL").replace("${TERMUX_PKG_VERSION}", version)
        digest = _assignment(recipe, "TERMUX_PKG_SHA256")
        if "$" in url or not re.fullmatch(r"[A-Za-z0-9.+_-]+", version):
            raise ValueError(f"unsupported source URL in Termux recipe: {name}")
        suffix = urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1]
        suffix = canonical(suffix)
        path, record = downloader.get(url, f"source-{name}-{suffix}", checked_hash(digest),
                                      cap=256 * 1024 * 1024, role="corresponding-source")
        record.update({"package": name, "version": package["Version"], "recipeCommit": commit,
                       "license": _assignment(recipe, "TERMUX_PKG_LICENSE")})
        source_files.append((path, record))
    return source_files


def ubuntu_source_packages(image):
    with tarfile.open(image, "r:*") as archive:
        status = None
        for member in archive:
            if member.name.removeprefix("./") == "var/lib/dpkg/status" and member.isfile():
                if status is not None or member.size > 16 * 1024 * 1024:
                    raise ValueError("invalid Ubuntu package status")
                status = archive.extractfile(member).read().decode("utf-8")
    if status is None:
        raise ValueError("Ubuntu image is missing its installed package status")
    result = set()
    for package in stanzas(status):
        if package.get("Status") != "install ok installed":
            continue
        name = package.get("Source", package["Package"])
        match = re.fullmatch(r"([a-z0-9][a-z0-9+.-]*)(?:\s+\(([^()]+)\))?", name)
        if not match:
            raise ValueError("invalid Ubuntu source package metadata")
        result.add((match[1], match[2] or package["Version"]))
    return sorted(result)


def fetch_ubuntu_sources(downloader, packages):
    if len(packages) > 1:
        def acquire(package):
            child = Downloader(downloader.cache, downloader.proxy, downloader.timeout, downloader.deadline)
            files = fetch_ubuntu_sources(child, [package])
            return files, child.records
        # Each worker owns its HTTPS opener; merge in package order for stable metadata.
        with ThreadPoolExecutor(max_workers=4) as pool:
            batches = list(pool.map(acquire, packages))
        files = []
        for batch, records in batches:
            files.extend(batch)
            downloader.records.extend(records)
        return files
    result = []
    for name, version in packages:
        query = urllib.parse.urlencode({"ws.op": "getPublishedSources", "source_name": name,
                                        "version": version, "exact_match": "true"})
        key = hashlib.sha256((name + "@" + version).encode()).hexdigest()[:16]
        raw, _ = downloader.text("https://api.launchpad.net/1.0/ubuntu/+archive/primary?" + query,
                                 f"ubuntu-{name}-{key}-publications.json")
        entries = json.loads(raw).get("entries", [])
        publication = next((entry for entry in entries
                            if entry.get("source_package_name") == name and entry.get("source_package_version") == version
                            and entry.get("distro_series_link", "").endswith("/noble")), None)
        if publication is None:
            raise ValueError(f"missing exact Ubuntu noble source publication: {name} {version}")
        endpoint = publication.get("self_link", "")
        https_url(endpoint)
        if urllib.parse.urlsplit(endpoint).hostname != "api.launchpad.net":
            raise ValueError("unexpected Ubuntu source publication host")
        raw, _ = downloader.text(endpoint + "?ws.op=sourceFileUrls&include_meta=true",
                                 f"ubuntu-{name}-{key}-source-files.json")
        files = json.loads(raw)
        if not isinstance(files, list) or not files:
            raise ValueError(f"missing Ubuntu source file metadata: {name}")
        for entry in files:
            if (not isinstance(entry, dict) or "url" not in entry or "sha256" not in entry
                    or type(entry.get("size")) is not int or entry["size"] <= 0):
                raise ValueError(f"invalid Ubuntu source file metadata: {name}")
            url = https_url(entry["url"])
            filename = urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1])
            canonical(filename)
            path, record = downloader.get(url, "ubuntu-source-" + filename,
                                           expected=checked_hash(entry["sha256"]), size=entry["size"],
                                           cap=512 * 1024 * 1024, role="corresponding-source")
            record.update({"package": name, "version": version, "distribution": "Ubuntu 24.04"})
            result.append((path, record))
    return result


def replay_inputs(info_path, cache):
    """Reuse a trusted prior build record; verify every consumed byte without network."""
    info_path, cache = Path(info_path), Path(cache)
    if info_path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("input lock exceeds metadata size limit")
    info = json.loads(info_path.read_text(encoding="utf-8"))
    if not isinstance(info, dict) or info.get("version") != 1 or info.get("platform") != "linux-arm64" or not isinstance(info.get("inputs"), list):
        raise ValueError("unsupported runtime input lock")
    result = {"records": info["inputs"], "libraries": [], "sources": []}
    for record in info["inputs"]:
        if not isinstance(record, dict) or not isinstance(record.get("file"), str):
            raise ValueError("invalid input lock record")
        name, role = record["file"], record.get("role")
        if canonical(name) != name or "/" in name:
            raise ValueError("input lock paths must be basenames")
        kind = None
        if role in ("ubuntu", "node", "proot", "library"):
            kind = role
        elif role == "input":
            if re.fullmatch(r"ubuntu-base-24\.04(?:\.\d+)?-base-arm64\.tar\.gz", name): kind = "ubuntu"
            elif re.fullmatch(r"node-v\d+\.\d+\.\d+-linux-arm64\.tar\.xz", name): kind = "node"
            elif record.get("package") == "proot": kind = "proot"
            elif record.get("package"): kind = "library"
        elif role in ("corresponding-source", "build-recipes-and-patches"):
            kind = "sources"
        if kind is None:
            continue
        path = cache / name
        checked = verify(path, record["sha256"])
        if checked["size"] != record.get("size"):
            raise ValueError("input lock size mismatch: " + name)
        pair = (path, record)
        if kind in ("library", "sources"):
            result["libraries" if kind == "library" else "sources"].append(pair)
        elif kind in result:
            raise ValueError("duplicate archive role in input lock: " + kind)
        else:
            result[kind] = pair
    if not all(role in result for role in ("ubuntu", "node", "proot")):
        raise ValueError("input lock is missing required archives")
    return result


def fetch_inputs(cache, node_version, proxy=None):
    if not re.fullmatch(r"\d+\.\d+\.\d+", node_version or ""):
        raise ValueError("--fetch requires an explicit --node-version X.Y.Z")
    downloader = Downloader(cache, proxy)
    sums, _ = downloader.text(UBUNTU + "SHA256SUMS", "ubuntu-SHA256SUMS")
    entries = checksums(sums)
    candidates = [n for n in entries if re.fullmatch(r"ubuntu-base-24\.04(?:\.\d+)?-base-arm64\.tar\.gz", n)]
    if not candidates:
        raise ValueError("official Ubuntu 24.04 arm64 image not listed")
    ubuntu_name = max(candidates, key=lambda n: tuple(int(p) for p in re.findall(r"\d+", n)[:3]))
    ubuntu, ubuntu_record = downloader.get(UBUNTU + ubuntu_name, ubuntu_name, entries[ubuntu_name])
    sums, _ = downloader.text(NODE + f"v{node_version}/SHASUMS256.txt", f"node-{node_version}-SHASUMS256.txt")
    entries = checksums(sums)
    node_name = f"node-v{node_version}-linux-arm64.tar.xz"
    if node_name not in entries:
        raise ValueError("official Node linux-arm64 archive not listed")
    node, node_record = downloader.get(NODE + f"v{node_version}/" + node_name, node_name, entries[node_name])
    node_source = f"node-v{node_version}.tar.xz"
    if node_source not in entries:
        raise ValueError("official Node source archive not listed")
    node_sources = [downloader.get(NODE + f"v{node_version}/" + node_source, node_source, entries[node_source], role="corresponding-source")]

    release, _ = downloader.text(TERMUX_DIST + "Release", "termux-Release")
    records = stanzas(release)
    if len(records) != 1 or "SHA256" not in records[0]:
        raise ValueError("Termux Release has no SHA256 index")
    indexes = {}
    for line in records[0]["SHA256"].splitlines():
        if line.strip():
            digest, size, name = line.split()
            canonical(name)
            indexes[name] = (checked_hash(digest), int(size))
    index_name = next((f"main/binary-aarch64/Packages{s}" for s in (".xz", ".gz", ".bz2", "")
                       if f"main/binary-aarch64/Packages{s}" in indexes), None)
    if index_name is None:
        raise ValueError("Termux Release has no aarch64 Packages index")
    digest, size = indexes[index_name]
    index, _ = downloader.get(TERMUX_DIST + index_name, "termux-" + index_name.rsplit("/", 1)[-1],
                              digest, size, cap=16 * 1024 * 1024, role="metadata")
    decompressor = {".xz": lzma.open, ".gz": gzip.open, ".bz2": bz2.open}.get(index.suffix, open)
    with decompressor(index, "rb") as stream:
        data = stream.read(32 * 1024 * 1024 + 1)
    if len(data) > 32 * 1024 * 1024:
        raise ValueError("Termux index decompression exceeds limit")
    packages = select_packages(stanzas(data.decode("utf-8")))
    selected = dependency_closure(packages)
    inputs = {}
    for name, package in sorted(selected.items()):
        filename = canonical(package["Filename"])
        path, record = downloader.get(TERMUX + filename, filename.rsplit("/", 1)[-1],
                                      package["SHA256"], int(package["Size"]), cap=128 * 1024 * 1024)
        record.update({"package": name, "version": package["Version"]})
        inputs[name] = (path, record)
    sources = node_sources + fetch_sources(downloader, selected)
    sources += fetch_ubuntu_sources(downloader, ubuntu_source_packages(ubuntu))
    return {"ubuntu": (ubuntu, ubuntu_record), "node": (node, node_record),
            "proot": inputs.pop("proot"), "libraries": list(inputs.values()),
            "records": downloader.records, "sources": sources}
