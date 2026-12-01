#!/usr/bin/env python3
"""Build the single-APK ARM64 local/remote client from verified runtime inputs."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

import nsgo_android
from build_android_runtime import BuildError, validate_manifest
from urllib.parse import urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parent.parent
ANDROID = "{http://schemas.android.com/apk/res/android}"
SERVICE = "dev.nsgo.pideckv2.runtime.RuntimeService"
RUNTIME_MANIFEST_URL = "https://github.com/ayuayue/PiDeck/releases/download/android-runtime-v1/runtime.json"
ASSET_HOOK = '''
	assetRoot := os.Getenv("PIDECK_LOCAL_RUNTIME_ASSETS")
	if assetRoot == "" { return nil, fmt.Errorf("local runtime assets directory is required") }
	for _, name := range []string{"runtime-source.json", "strings.json"} {
		data, err := os.ReadFile(filepath.Join(assetRoot, name))
		if err != nil { return nil, err }
		files = append(files, apk.File{Name: "assets/pideck-runtime/" + name, Data: data})
	}
	return files, nil'''


def runtime_source(manifest_path=None):
    endpoint = RUNTIME_MANIFEST_URL
    if manifest_path is not None:
        manifest = validate_manifest(Path(manifest_path))
        url = urlsplit(manifest["url"])
        endpoint = urlunsplit((url.scheme, url.netloc, url.path.rsplit("/", 1)[0] + "/runtime.json", "", ""))
    source = {"url": endpoint}
    github = "https://github.com/ayuayue/PiDeck/releases/download/"
    if endpoint.startswith(github):
        source["mirrors"] = ["https://atomgit.com/ayuayue/PiDeck/releases/download/" + endpoint[len(github):]]
    return source


def verify_apk_bundle(apk, expected):
    with zipfile.ZipFile(apk) as packaged:
        names = packaged.namelist()
        if len(names) != len(set(names)):
            raise BuildError("local APK contains duplicate entries")
        source = "assets/pideck-runtime/runtime-source.json"
        if packaged.getinfo(source).file_size > 65536 or json.loads(packaged.read(source)) != expected:
            raise BuildError("local APK runtime download source differs from its input")
        if any(name.endswith(("/runtime.zip", "/PiDeck-Runtime-linux-arm64.zip")) for name in names):
            raise BuildError("the local APK must download its runtime instead of embedding a ZIP")
        dex = packaged.read("classes.dex")
        for name in (b"Ldev/nsgo/pideckv2/runtime/RuntimeControlView;", b"Ldev/nsgo/pideckv2/runtime/RuntimeService;"):
            if name not in dex:
                raise BuildError("local APK is missing its native runtime bridge or service")


def patch_manifest(text):
    ET.register_namespace("android", ANDROID[1:-1])
    manifest = ET.fromstring(text)
    application = manifest.find("application")
    if application is None:
        raise BuildError("NSGo manifest has no application")
    if any(node.get(ANDROID + "name") == SERVICE for node in application.findall("service")):
        raise BuildError("runtime service already declared")
    ET.SubElement(manifest, "uses-permission", {ANDROID + "name": "android.permission.FOREGROUND_SERVICE"})
    ET.SubElement(application, "service", {ANDROID + "name": SERVICE, ANDROID + "exported": "false"})
    return ET.tostring(manifest, encoding="unicode")


def patch_packager(text):
    old = 'return append([]apk.File{{Name: "classes.dex", Data: androidruntime.ClassesDex}}, classes...), nil'
    if text.count(old) != 1:
        raise BuildError("NSGo Android packaging source changed; review the local asset insertion")
    return text.replace(old, 'files := append([]apk.File{{Name: "classes.dex", Data: androidruntime.ClassesDex}}, classes...)' + ASSET_HOOK)


def string_catalog(root=ROOT):
    catalogs = {}
    for language, directory in (("en", "values"), ("zh", "values-zh-rCN")):
        resource = ET.parse(root / "android/runtime/res" / directory / "strings.xml").getroot()
        catalogs[language] = {node.attrib["name"]: "".join(node.itertext()) for node in resource.findall("string")}
    return catalogs


def write_assets(directory, source):
    directory.mkdir(parents=True)
    (directory / "runtime-source.json").write_text(json.dumps(source), encoding="utf-8")
    (directory / "strings.json").write_text(json.dumps(string_catalog(), ensure_ascii=False), encoding="utf-8")


def run(command, environment, timeout=300):
    return nsgo_android.run(command, env=environment, timeout=timeout)


def build_tool(module, destination, jdk, android, dexer, environment):
    # Reuse the exact NSGo Java runtime preparation without editing its cache.
    original = nsgo_android.prepare_tool(environment)
    base = original.parent
    classes = destination / "classes"
    classes.mkdir()
    sources = sorted((ROOT / "android/runtime/src/dev/nsgo/pideckv2/runtime").glob("*.java"))
    sources = [path for path in sources if path.name not in ("MainActivity.java", "RuntimeText.java")]
    text_source = ROOT / "android/runtime/src/dev/nsgo/pideckv2/runtime/RuntimeText.java"
    text = text_source.read_text(encoding="utf-8")
    marker = 'private static final String EMBEDDED = "{}";'
    if text.count(marker) != 1:
        raise BuildError("RuntimeText embedded catalog marker changed")
    catalog = json.dumps(string_catalog(), ensure_ascii=False)
    generated = destination / "RuntimeText.java"
    generated.write_text(text.replace(marker, 'private static final String EMBEDDED = ' + json.dumps(catalog) + ';'), encoding="utf-8")
    sources.extend((generated, ROOT / "android/local/RuntimeControlView.java"))
    suffix = ".exe" if os.name == "nt" else ""
    args = ["-encoding", "UTF-8", "--release", "17", "-classpath", os.pathsep.join(map(str, (android, base / "classes.jar"))), "-d", str(classes), *map(str, sources)]
    argfile = destination / "javac.args"
    argfile.write_text("\n".join(json.dumps(arg.replace("\\", "/")) for arg in args), encoding="utf-8")
    run([jdk / ("bin/javac" + suffix), "@" + str(argfile)], environment)
    app_jar = destination / "local.jar"
    with zipfile.ZipFile(app_jar, "w") as archive:
        for path in sorted(classes.rglob("*.class")):
            archive.write(path, path.relative_to(classes).as_posix())
    dex = destination / "dex"
    dex.mkdir()
    run([jdk / ("bin/java" + suffix), "-cp", dexer, "com.android.tools.r8.D8", "--lib", android,
         "--min-api", "28", "--output", dex, base / "classes.dex", app_jar], environment)
    if sorted(path.name for path in dex.glob("classes*.dex")) != ["classes.dex"]:
        raise BuildError("local runtime must fit in one classes.dex")
    source = destination / "nsgo-source"
    shutil.copytree(module, source, copy_function=shutil.copyfile)
    runtime = source / "internal/platform/android/runtime"
    shutil.copyfile(dex / "classes.dex", runtime / "classes.dex")
    manifest = runtime / "AndroidManifest.xml"
    manifest.write_text(patch_manifest(manifest.read_text(encoding="utf-8")), encoding="utf-8")
    packager = source / "cmd/nsgo/android.go"
    packager.write_text(patch_packager(packager.read_text(encoding="utf-8")), encoding="utf-8")
    modfile = destination / "tool.mod"
    shutil.copyfile(ROOT / "go.mod", modfile)
    shutil.copyfile(ROOT / "go.sum", modfile.with_suffix(".sum"))
    run(["go", "mod", "edit", "-modfile", modfile, "-replace=github.com/nsgo-dev/nsgo=" + str(source)], environment)
    host = json.loads(nsgo_android.run(["go", "env", "-json", "GOHOSTOS", "GOHOSTARCH"], capture=True))
    tool = destination / ("nsgo-local" + suffix)
    run(["go", "build", "-modfile", modfile, "-o", tool, "github.com/nsgo-dev/nsgo/cmd/nsgo"],
        environment | {"GOOS": host["GOHOSTOS"], "GOARCH": host["GOHOSTARCH"]})
    return tool


def build(arguments, environment=None, source=None):
    """Build one ARM64 APK, preserving the caller's NSGo signing/version/output flags."""
    source = source or runtime_source()
    environment = dict(os.environ if environment is None else environment)
    android, dexer = nsgo_android.android_tools(environment)
    jdk = nsgo_android.jdk_home(environment)
    environment["JAVA_HOME"] = str(jdk)
    selected = json.loads(nsgo_android.run(["go", "list", "-m", "-json", "github.com/nsgo-dev/nsgo"], capture=True))
    module = Path(selected.get("Replace", selected)["Dir"])
    cache = ROOT / ".nsgo/android-local"
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-", dir=cache, ignore_cleanup_errors=True) as temporary:
        work = Path(temporary).resolve()
        assets = work / "assets"
        write_assets(assets, source)
        tool = build_tool(module, work, jdk, android, dexer, environment)
        environment.update({"NSGO_NO_DELEGATE": "1", "PIDECK_LOCAL_RUNTIME_ASSETS": str(assets)})
        run([tool, *local_build_arguments(arguments)], environment, timeout=1200)
        output = ROOT / "dist"
        for index, value in enumerate(arguments):
            if value == "-output" and index + 1 < len(arguments):
                output = Path(arguments[index + 1])
            elif value.startswith("-output="):
                output = Path(value.split("=", 1)[1])
        apks = list(output.rglob("*-android-arm64.apk"))
        if not apks:
            raise BuildError("build completed without an ARM64 APK")
        apk = max(apks, key=lambda path: path.stat().st_mtime_ns)
        verify_apk_bundle(apk, source)
        print(f"Verified lean APK: {apk} ({apk.stat().st_size / 1024 / 1024:.2f} MiB)", flush=True)
    return 0


def local_build_arguments(arguments):
    values = list(arguments)
    flag = "-X example.com/pideck/internal/client.androidLocalRuntime=1"
    for index, value in enumerate(values):
        if value == "-ldflags" and index + 1 < len(values):
            values[index + 1] += " " + flag
            break
        if value.startswith("-ldflags="):
            values[index] += " " + flag
            break
    else:
        values.extend(("-ldflags", flag))
    return values


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-manifest", type=Path,
                        help="derive the download endpoint from a prepared release; no ZIP is bundled")
    parser.add_argument("--sdk", type=Path)
    parser.add_argument("--java-home", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/android-runtime/local-app")
    args = parser.parse_args(argv)
    source = runtime_source(args.runtime_manifest)
    environment = os.environ.copy()
    if args.sdk:
        environment["ANDROID_HOME"] = str(args.sdk.resolve())
    if args.java_home:
        environment["JAVA_HOME"] = str(args.java_home.resolve())
    build(["build", "-target", "android_arm64", "-channel", "direct", "-output", str(args.output.resolve())], environment, source)
    apks = sorted(path for path in args.output.rglob("*.apk")
                  if "releases" not in path.relative_to(args.output).parts
                  and path.name != "PiDeck-Local-android-arm64.apk")
    if len(apks) != 1:
        raise BuildError("expected exactly one local ARM64 APK")
    target = (args.runtime_manifest.resolve().parent if args.runtime_manifest else args.output.resolve()) / "PiDeck-Local-android-arm64.apk"
    verify_apk_bundle(apks[0], source)
    if apks[0].resolve() != target.resolve():
        shutil.copyfile(apks[0], target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".apk.sha256").write_text(f"{digest}  {target.name}\n", encoding="utf-8")
    print("Local/remote APK:", target, flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (BuildError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"Local APK build failed: {error}", file=sys.stderr)
        sys.exit(1)
