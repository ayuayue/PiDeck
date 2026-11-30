#!/usr/bin/env python3
"""Build/run the SDK-only instrumentation suite in a disposable Android emulator."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
import re
import socket
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

import build_android_runtime as builder


def run(command, timeout=45, environment=None):
    result = subprocess.run(list(map(str, command)), capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=timeout, check=False, env=environment)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


@contextmanager
def isolated_adb(args, executable):
    # A fresh key and server keep this disposable VM independent of the user's adb cache.
    with tempfile.TemporaryDirectory(prefix=".runtime-adb-", dir=args.output) as directory:
        preferences = Path(directory).resolve() / ".android"
        preferences.mkdir()
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            server_port = reservation.getsockname()[1]
        # Omit the host for adb's loopback listener; Windows rejects a numeric listen hostname.
        endpoint = f"tcp:{server_port}"
        environment = os.environ.copy()
        environment.update({"ANDROID_USER_HOME": str(preferences), "ANDROID_EMULATOR_HOME": str(preferences),
                            "ANDROID_AVD_HOME": str(args.avd_home.resolve()),
                            "ADB_VENDOR_KEYS": str(preferences / "adbkey"),
                            "ADB_SERVER_SOCKET": endpoint, "ANDROID_ADB_SERVER_PORT": str(server_port),
                            "ADB_LOCAL_TRANSPORT_MAX_PORT": "5683"})
        run([executable, "keygen", preferences / "adbkey"], timeout=15, environment=environment)
        base = [executable, "-H", "127.0.0.1", "-P", str(server_port)]
        with (args.output / "adb-server.stdout.log").open("w") as stdout, (args.output / "adb-server.stderr.log").open("w") as stderr:
            server = subprocess.Popen([str(executable), "-L", endpoint, "--one-device", "pideck-disposable-test-only",
                                       "server", "nodaemon"], env=environment, stdout=stdout, stderr=stderr,
                                      stdin=subprocess.DEVNULL)
            try:
                deadline = time.monotonic() + 10
                while True:
                    if server.poll() is not None:
                        raise RuntimeError("isolated test adb server exited; inspect its logs")
                    try:
                        with socket.create_connection(("127.0.0.1", server_port), timeout=0.2):
                            break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise RuntimeError("isolated test adb server startup deadline expired")
                        threading.Event().wait(0.1)
                yield base, environment
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait(timeout=5)


@contextmanager
def device_session(args, adb):
    if not args.avd:
        raise RuntimeError("a managed disposable --avd is required")
    if not args.avd_home or not (args.avd_home / (args.avd + ".avd")).is_dir():
        raise RuntimeError("--avd requires an existing disposable AVD under --avd-home")
    if any(line.split()[:1] == [args.device] for line in run([adb[0], "devices"]).splitlines()):
        raise RuntimeError("refusing to replace an already running emulator")
    port = args.device.removeprefix("emulator-")
    if not port.isdigit() or int(port) % 2 or not 5554 <= int(port) <= 5682:
        raise RuntimeError("emulator console port must be even and between 5554 and 5682")
    for candidate in (int(port), int(port) + 1):
        try:
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", candidate))
        except OSError as error:
            raise RuntimeError(f"emulator port {candidate} unavailable: {error}; choose a free console/ADB pair") from error
    executable = args.sdk / ("emulator/emulator.exe" if os.name == "nt" else "emulator/emulator")
    # Goldfish initializes its trusted adb key only for fresh userdata, not on each boot.
    with isolated_adb(args, adb[0]) as session, \
         tempfile.TemporaryDirectory(prefix=".runtime-guest-", dir=args.output) as guest_data, \
         (args.output / "emulator.stdout.log").open("w") as stdout, \
         (args.output / "emulator.stderr.log").open("w") as stderr:
        base, environment = session
        adb[:] = [*base, "-s", args.device]
        data = Path(guest_data).resolve()
        phone_ui = getattr(args, "phone_ui", False)
        process = subprocess.Popen([str(executable), "-avd", args.avd, "-port", port,
                                    "-datadir", str(data), "-data", str(data / "userdata.img"),
                                    "-cache", str(data / "cache.img"), "-no-window", "-no-snapshot",
                                    "-no-audio", "-no-boot-anim", "-camera-back", "none", "-camera-front", "none",
                                    "-memory", "4096" if phone_ui else "2560", "-cores", "4" if phone_ui else "2",
                                    "-gpu", "swiftshader_indirect"],
                                   env=environment, stdout=stdout, stderr=stderr, stdin=subprocess.DEVNULL)
        verified_target = False
        try:
            deadline = time.monotonic() + 120
            condition_wait = threading.Event()
            while True:
                if process.poll() is not None:
                    raise RuntimeError("test emulator exited; inspect its logs")
                try:
                    if run([*adb, "shell", "getprop", "sys.boot_completed"], timeout=5).strip() == "1":
                        is_emulator = run([*adb, "shell", "getprop", "ro.boot.qemu"]).strip() == "1"
                        avd_name = run([*adb, "shell", "getprop", "ro.boot.qemu.avd_name"]).strip()
                        if not is_emulator or avd_name != args.avd:
                            raise ValueError("connected device is not the requested disposable AVD")
                        verified_target = True
                        break
                except (RuntimeError, subprocess.TimeoutExpired):
                    pass
                if time.monotonic() >= deadline:
                    raise RuntimeError("test emulator did not become reachable through ADB within 120 seconds")
                condition_wait.wait(1)
            yield
        finally:
            if process.poll() is None:
                try:
                    if not verified_target:
                        raise RuntimeError("device identity was not established")
                    run([*adb, "emu", "kill"], timeout=10)
                    process.wait(timeout=20)
                except (RuntimeError, subprocess.TimeoutExpired):
                    if os.name == "nt":
                        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, timeout=10)
                    else:
                        process.terminate()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--sdk", type=Path, required=True)
    parser.add_argument("--java-home", type=Path, required=True)
    parser.add_argument("--device", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--avd", required=True, help="start and stop this disposable AVD in the same managed process")
    parser.add_argument("--avd-home", type=Path)
    parser.add_argument("--phone-ui", action="store_true", help="exercise the actual approval overlay against a test-only application")
    args = parser.parse_args()
    if not args.device.startswith("emulator-"):
        parser.error("this suite only installs into a disposable emulator")
    root = Path(__file__).resolve().parent.parent
    sdk = args.sdk / "build-tools/36.0.0"
    suffix = ".exe" if os.name == "nt" else ""
    java = builder.java_tool(args.java_home, "java")
    javac = builder.java_tool(args.java_home, "javac")
    android = args.sdk / "platforms/android-36/android.jar"
    key = args.apk.parent / "PiDeck-Runtime-debug.keystore"
    if not args.apk.is_file() or not key.is_file():
        parser.error("build the companion APK with its debug keystore first")
    args.output.mkdir(parents=True, exist_ok=True)
    stem = "phone-ui" if args.phone_ui else "instrumentation"
    checks = 7 if args.phone_ui else 9
    test_package = "dev.nsgo.pideckv2.runtime." + ("uitests" if args.phone_ui else "tests")
    test_class = "PhoneUiInstrumentation" if args.phone_ui else "RuntimeInstrumentation"
    marker = f"PIDECK_{'PHONE_UI' if args.phone_ui else 'RUNTIME'}_TESTS_PASSED={checks}"
    test_apk = args.output / ("PiDeck-Runtime-phone-ui.apk" if args.phone_ui else "PiDeck-Runtime-instrumentation.apk")
    activities = '''<activity android:name=".PhoneFixtureActivity" android:exported="true" android:launchMode="singleTop"/>
 <activity android:name=".PhoneFixtureActivity$Other" android:exported="true"/>''' if args.phone_ui else ""
    target_sdk = 36 if args.phone_ui else 28
    sources = [root / f"android/runtime/tests/{test_class}.java"]
    if args.phone_ui:
        sources.append(root / "android/runtime/tests/PhoneFixtureActivity.java")
    with tempfile.TemporaryDirectory(prefix="runtime-instrumentation-", dir=args.output) as name:
        work = Path(name)
        manifest = work / "AndroidManifest.xml"
        manifest.write_text(f'''<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="{test_package}">
 <uses-sdk android:minSdkVersion="28" android:targetSdkVersion="{target_sdk}"/>
 <application android:label="PiDeck Runtime tests" android:theme="@android:style/Theme.Material.Light.NoActionBar">{activities}</application>
 <instrumentation android:name=".{test_class}" android:targetPackage="dev.nsgo.pideckv2.runtime" android:functionalTest="true"/>
</manifest>''', encoding="utf-8")
        base = work / "base.apk"
        run([sdk / ("aapt2" + suffix), "link", "-I", android, "--manifest", manifest, "-o", base])
        classes, dex = work / "classes", work / "dex"
        classes.mkdir()
        dex.mkdir()
        boot = os.pathsep.join(map(str, (android, sdk / "core-lambda-stubs.jar")))
        run([javac, "-encoding", "UTF-8", "-source", "8", "-target", "8", "-bootclasspath", boot,
             "-d", classes, *sources])
        run([java, "-cp", sdk / "lib/d8.jar", "com.android.tools.r8.D8", "--min-api", "28", "--lib", android,
             "--output", dex, *sorted(classes.rglob("*.class"))])
        with zipfile.ZipFile(base, "a") as archive:
            archive.write(dex / "classes.dex", "classes.dex")
        aligned = work / "aligned.apk"
        run([sdk / ("zipalign" + suffix), "-f", "4", base, aligned])
        run([java, "-jar", sdk / "lib/apksigner.jar", "sign", "--ks", key, "--ks-key-alias", "androiddebugkey",
             "--ks-pass", "pass:android", "--key-pass", "pass:android", "--out", test_apk, aligned])
    binding = {"version": 1, "expectedChecks": checks,
               "runtimeApkSha256": hashlib.sha256(args.apk.read_bytes()).hexdigest(),
               "testApkSha256": hashlib.sha256(test_apk.read_bytes()).hexdigest()}
    adb = [args.sdk / ("platform-tools/adb" + suffix), "-s", args.device]
    with device_session(args, adb):
        print(run([*adb, "install", "--no-incremental", "-r", args.apk]), end="", flush=True)
        print(run([*adb, "install", "--no-incremental", "-r", test_apk]), end="", flush=True)
        try:
            report = run([*adb, "shell", "am", "instrument", "-w", "-r", f"{test_package}/.{test_class}"],
                         timeout=120 if args.phone_ui else 45)
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            if not args.phone_ui:
                raise
            report = "INSTRUMENTATION_COMMAND_FAILED\n" + "\n".join("COMMAND_ERROR: " + line for line in str(error).splitlines()) + "\n"
        report_bytes = report.encode("utf-8")
        binding["reportSha256"] = hashlib.sha256(report_bytes).hexdigest()
        outputs = [(stem + ".txt", report_bytes),
                   (stem + ".json", (json.dumps(binding, indent=2) + "\n").encode("utf-8"))]
        if args.phone_ui:
            for filename, command in [("phone-ui-logcat.txt", ["logcat", "-d", "-b", "main", "-b", "system", "-b", "crash", "-t", "400"]),
                                      ("phone-ui-anr.txt", ["shell", "dumpsys", "activity", "lastanr"])]:
                try:
                    diagnostic = run([*adb, *command], timeout=10)
                except (RuntimeError, subprocess.TimeoutExpired) as error:
                    diagnostic = "Diagnostic unavailable: " + str(error)
                outputs.append((filename, diagnostic[-128000:].encode("utf-8")))
        for filename, data in outputs:
            with tempfile.NamedTemporaryFile(dir=args.output, prefix=f".{stem}-", delete=False) as stream:
                pending = Path(stream.name)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                pending.replace(args.output / filename)
            finally:
                pending.unlink(missing_ok=True)
        if args.phone_ui:
            for label in ("approval", "failure"):
                try:
                    run([*adb, "pull", f"/data/local/tmp/pideck-phone-ui-{label}.png",
                         args.output / f"phone-ui-{label}.png"], timeout=10)
                except (RuntimeError, subprocess.TimeoutExpired):
                    pass  # Screenshots are diagnostics; the bound raw report determines the result.
    print(report)
    if not re.search(re.escape(marker) + r"(?:\r?\n|$)", report) or not re.search(r"(?m)^INSTRUMENTATION_CODE: -1\r?$", report):
        raise RuntimeError(f"Android runtime {stem} did not pass all {checks} checks")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1)
