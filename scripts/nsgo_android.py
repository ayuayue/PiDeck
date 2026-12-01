#!/usr/bin/env python3
"""Build Android with NSGo's Java runtime compiled from the selected Go module."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parent.parent


def run(command, *, env=None, capture=False, timeout=300):
    result = subprocess.run(list(map(str, command)), cwd=ROOT, env=env, check=True,
                            text=True, encoding="utf-8", errors="replace", timeout=timeout,
                            stdout=subprocess.PIPE if capture else None)
    return result.stdout if capture else ""


def jdk_home(environment):
    """Prefer configured tools, then the JBR bundled with installed Windows IDEs."""
    candidates = []
    if environment.get("JAVA_HOME"):
        candidates.append(Path(environment["JAVA_HOME"]))
    javac = shutil.which("javac", path=environment.get("PATH"))
    if javac:
        candidates.append(Path(javac).resolve().parent.parent)
    if os.name == "nt":
        local = Path(environment.get("LOCALAPPDATA", ""))
        programs = Path(environment.get("ProgramFiles", "C:/Program Files"))
        candidates.extend([programs / "Android/Android Studio/jbr",
                           local / "Programs/Android Studio/jbr", local / "Programs/IntelliJ IDEA/jbr"])
    suffix = ".exe" if os.name == "nt" else ""
    for candidate in candidates:
        java, compiler = candidate / f"bin/java{suffix}", candidate / f"bin/javac{suffix}"
        if not java.is_file() or not compiler.is_file():
            continue
        version = run([compiler, "-version"], capture=True, timeout=15)
        match = re.search(r"javac\s+(\d+)", version)
        if match and int(match[1]) >= 17:
            return candidate.resolve()
    raise ValueError("重编 NSGo Android 运行时需要 JDK 17+；请设置 JAVA_HOME 或将 javac 加入 PATH")


def android_tools(environment):
    sdk = environment.get("ANDROID_HOME") or environment.get("ANDROID_SDK_ROOT")
    if not sdk:
        raise ValueError("请设置 ANDROID_HOME，安装 platforms;android-36 和 build-tools;36.0.0")
    sdk = Path(sdk)
    android = sdk / "platforms/android-36/android.jar"
    dexers = sorted(sdk.glob("build-tools/*/lib/d8.jar"), key=lambda p: tuple(
        int(part) for part in re.findall(r"\d+", p.parent.parent.name)))
    if not android.is_file() or not dexers:
        raise ValueError("Android SDK 缺少 platforms;android-36 或 build-tools 的 lib/d8.jar")
    return android.resolve(), dexers[-1].resolve()


def source_key(module, android, dexer):
    java = module / "internal/platform/android/java/dev/oneo/nsgo"
    runtime = module / "internal/platform/android/runtime"
    inputs = sorted(java.glob("*.java")) + [runtime / name for name in (
        "build.sh", "play_review.py", "play-review.pro")]
    inputs += [ROOT / "go.mod", ROOT / "go.sum", Path(__file__).resolve(), android, dexer]
    digest = hashlib.sha256()
    for path in inputs:
        digest.update(str(path).encode())
        digest.update(path.read_bytes())
    digest.update(os.environ.get("GOFLAGS", "").encode())
    digest.update(run(["go", "version"], capture=True, timeout=15).encode())
    return digest.hexdigest()


def write_runtime_jar(classes, notice, destination):
    """Match NSGo's embedding jar: deterministic classes plus the SDK notice."""
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(classes.rglob("*.class")):
            entry = zipfile.ZipInfo(path.relative_to(classes).as_posix(), (2000, 1, 1, 0, 0, 2))
            archive.writestr(entry, path.read_bytes())
        entry = zipfile.ZipInfo("META-INF/nsgo-play-review-NOTICE.txt", (2000, 1, 1, 0, 0, 2))
        archive.writestr(entry, notice.read_bytes())


def build_runtime(module, destination, jdk, android, dexer, environment):
    """Use the exact sources, SDK checksums and shrink rules NSGo ships."""
    runtime = module / "internal/platform/android/runtime"
    sources = sorted((runtime.parent / "java/dev/oneo/nsgo").glob("*.java"))
    if not sources:
        raise ValueError("所选 NSGo 模块没有 Android Java 源码")
    suffix = ".exe" if os.name == "nt" else ""
    java, javac = jdk / f"bin/java{suffix}", jdk / f"bin/javac{suffix}"
    classes = destination / "classes"
    classes.mkdir()
    # JDK 17 javac reads sources in the platform charset (GBK on Chinese Windows).
    # javac supports an argument file, avoiding Windows' command-line limit.
    arguments = ["-nowarn", "-Xlint:-options", "-encoding", "UTF-8", "--release", "17",
                 "-classpath", str(android), "-d", str(classes), *map(str, sources)]
    argfile = destination / "javac.args"
    argfile.write_text("\n".join(json.dumps(arg.replace("\\", "/")) for arg in arguments), encoding="utf-8")
    run([javac, "@" + str(argfile)], env=environment)
    review = destination / "review"
    run([sys.executable, "-X", "utf8", runtime / "play_review.py", review], env=environment, timeout=360)
    review_jar = destination / "review.jar"
    run([java, "-cp", dexer, "com.android.tools.r8.R8", "--release", "--classfile",
         "--lib", android, "--pg-conf", runtime / "play-review.pro", "--output", review_jar,
         *sorted(review.glob("*.jar"))], env=environment)
    runtime_jar = destination / "classes.jar"
    write_runtime_jar(classes, review / "NOTICE.txt", runtime_jar)
    run([java, "-cp", dexer, "com.android.tools.r8.D8", "--lib", android, "--min-api", "28",
         "--output", destination, runtime_jar, review_jar], env=environment)
    if [path.name for path in destination.glob("classes*.dex")] != ["classes.dex"]:
        raise ValueError("重编 NSGo Android 运行时必须生成且只生成一份 classes.dex")


def nsgo_module_dir():
    args = ["go", "list", "-m", "-json", "github.com/nsgo-dev/nsgo"]
    module = json.loads(run(args, capture=True))
    selected = module.get("Replace", module)
    if not selected.get("Dir"):
        run(["go", "mod", "download", "github.com/nsgo-dev/nsgo"])
        module = json.loads(run(args, capture=True))
        selected = module.get("Replace", module)
    directory = selected.get("Dir")
    if not directory:
        raise ValueError("找不到所选 NSGo 模块的源码目录")
    return Path(directory).resolve()


def prepare_tool(environment):
    module_dir = nsgo_module_dir()
    android, dexer = android_tools(environment)
    jdk = jdk_home(environment)
    key = source_key(module_dir, android, dexer)
    cache = ROOT / ".nsgo/android-runtime"
    cache.mkdir(parents=True, exist_ok=True)
    directory = cache / key
    executable = directory / ("nsgo.exe" if os.name == "nt" else "nsgo")
    if executable.is_file():
        return executable
    print("重编所选 NSGo 源码的 Android 运行时并生成打包工具…", flush=True)
    # Windows antivirus/indexers may briefly lock fresh files; a leftover scratch
    # copy must not fail a build whose tool was already published.
    with tempfile.TemporaryDirectory(prefix="prepare-", dir=cache, ignore_cleanup_errors=True) as temporary:
        work = Path(temporary).resolve()
        build_env = environment.copy()
        build_env["JAVA_HOME"] = str(jdk)
        build_runtime(module_dir, work, jdk, android, dexer, build_env)
        # Go forbids overlays below GOMODCACHE. Build from an isolated copy;
        # the app still compiles against its original, unchanged Go module.
        source = work / "nsgo-source"
        shutil.copytree(module_dir, source, copy_function=shutil.copyfile)
        runtime = source / "internal/platform/android/runtime"
        for name in ("classes.dex", "classes.jar"):
            destination = runtime / name
            destination.chmod(0o600)
            shutil.copyfile(work / name, destination)
        modfile = work / "tool.mod"
        shutil.copyfile(ROOT / "go.mod", modfile)
        shutil.copyfile(ROOT / "go.sum", modfile.with_suffix(".sum"))
        run(["go", "mod", "edit", "-modfile", modfile,
             "-replace=github.com/nsgo-dev/nsgo=" + str(source)])
        host = json.loads(run(["go", "env", "-json", "GOHOSTOS", "GOHOSTARCH"], capture=True))
        tool_env = build_env | {"GOOS": host["GOHOSTOS"], "GOARCH": host["GOHOSTARCH"]}
        tool = work / executable.name
        run(["go", "build", "-modfile", modfile, "-o", tool,
             "github.com/nsgo-dev/nsgo/cmd/nsgo"], env=tool_env)
        directory.mkdir(exist_ok=True)
        for name in ("classes.dex", "classes.jar"):
            shutil.copyfile(work / name, directory / name)
        # Publish only a completely built tool. The original module cache is read-only.
        tool.replace(executable)
    return executable


def main(arguments=None):
    arguments = list(sys.argv[1:] if arguments is None else arguments)
    if not arguments or arguments[0] != "build":
        raise ValueError("用法：python3 scripts/nsgo_android.py build -target android_arm64 [NSGo 构建参数]")
    target = ""
    for index, argument in enumerate(arguments):
        if argument == "-target" and index + 1 < len(arguments):
            target = arguments[index + 1]
        elif argument.startswith("-target="):
            target = argument.split("=", 1)[1]
    if not target or any(part != "android" and not part.startswith("android_") for part in target.split(",")):
        raise ValueError("必须显式指定 Android 构建目标")
    environment = os.environ.copy()
    if target == "android_arm64":
        # The normal phone build includes the service, but downloads Linux on first use.
        import build_android_local
        return build_android_local.build(arguments, environment)
    tool = prepare_tool(environment)
    # The selected module's tool would otherwise delegate back to the unpatched go tool.
    environment["NSGO_NO_DELEGATE"] = "1"
    run([tool, *arguments], env=environment, timeout=1200)
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError, KeyError) as error:
        print(f"Android 构建失败：{error}", file=sys.stderr)
        sys.exit(1)
