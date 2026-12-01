"""Regression checks for matching NSGo Java/Go runtime builds."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nsgo_android as builder


class AndroidBuildTests(unittest.TestCase):
    def test_requires_an_explicit_android_target(self):
        with mock.patch.object(builder, "prepare_tool") as prepare:
            for arguments in (["build"], ["build", "-target", "windows_x64"],
                              ["build", "-target=android_arm64,linux_x64"]):
                with self.assertRaisesRegex(ValueError, "Android"):
                    builder.main(arguments)
            prepare.assert_not_called()

    def test_runtime_failure_never_builds_an_apk(self):
        with mock.patch.object(builder, "prepare_tool", side_effect=ValueError("javac failed")), \
             mock.patch.object(builder, "run") as run:
            with self.assertRaisesRegex(ValueError, "javac failed"):
                builder.main(["build", "-target", "android_x64"])
            run.assert_not_called()

    def test_forwards_release_flags_and_keeps_the_rebuilt_tool(self):
        arguments = ["build", "-target", "android_x64", "-version", "2.1.0", "-keystore", "release.p12"]
        with mock.patch.object(builder, "prepare_tool", return_value=Path("rebuilt-nsgo")), \
             mock.patch.object(builder, "run") as run:
            self.assertEqual(builder.main(arguments), 0)
            call = run.call_args
            self.assertEqual(call.args[0], [Path("rebuilt-nsgo"), *arguments])
            self.assertEqual(call.kwargs["env"]["NSGO_NO_DELEGATE"], "1")

    def test_phone_build_routes_through_the_local_remote_packager(self):
        import build_android_local
        for target in (["-target", "android_arm64"], ["-target=android_arm64"]):
            arguments = ["build", *target, "-version", "2.1.0", "-keystore", "release.p12", "-installers=false"]
            with mock.patch.object(build_android_local, "build", return_value=0) as build, \
                 mock.patch.object(builder, "prepare_tool") as prepare:
                self.assertEqual(builder.main(arguments), 0)
                self.assertEqual(build.call_args.args[0], arguments)
                prepare.assert_not_called()

    def test_phone_build_downloads_nsgo_on_a_cold_cache(self):
        import build_android_local
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            module = root / "nsgo"
            module.mkdir()
            selected = {"Path": "github.com/nsgo-dev/nsgo", "Version": "v0.1.0"}
            go_list = ["go", "list", "-m", "-json", selected["Path"]]
            go_download = ["go", "mod", "download", selected["Path"]]
            responses = [json.dumps(selected), "", json.dumps(selected | {"Dir": str(module)})]
            with mock.patch.object(build_android_local, "ROOT", root), \
                 mock.patch.object(builder, "android_tools", return_value=(root / "android.jar", root / "d8.jar")), \
                 mock.patch.object(builder, "jdk_home", return_value=root / "jdk"), \
                 mock.patch.object(builder, "run", side_effect=responses) as run, \
                 mock.patch.object(build_android_local, "build_tool",
                                   side_effect=subprocess.CalledProcessError(1, "build tool")) as build_tool:
                with self.assertRaises(subprocess.CalledProcessError):
                    builder.main(["build", "-target", "android_arm64"])
                self.assertEqual(build_tool.call_args.args[0], module)
                self.assertEqual(run.call_args_list, [mock.call(go_list, capture=True), mock.call(go_download),
                                                      mock.call(go_list, capture=True)])

    def test_runtime_jar_is_deterministic_and_carries_licenses(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            classes = root / "classes/dev/oneo/nsgo"
            classes.mkdir(parents=True)
            (classes / "NsgoView.class").write_bytes(b"compiled runtime")
            notice = root / "NOTICE.txt"
            notice.write_text("pinned Play SDK licenses")
            paths = [root / "first.jar", root / "second.jar"]
            for path in paths:
                builder.write_runtime_jar(root / "classes", notice, path)
            self.assertEqual(paths[0].read_bytes(), paths[1].read_bytes())
            with zipfile.ZipFile(paths[0]) as archive:
                self.assertEqual(archive.read("dev/oneo/nsgo/NsgoView.class"), b"compiled runtime")
                self.assertEqual(archive.read("META-INF/nsgo-play-review-NOTICE.txt"), notice.read_bytes())

    def test_rebuild_cache_tracks_java_and_go_dependencies(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            module = root / "module"
            java = module / "internal/platform/android/java/dev/oneo/nsgo/Protocol.java"
            runtime = module / "internal/platform/android/runtime"
            java.parent.mkdir(parents=True)
            runtime.mkdir(parents=True)
            java.write_text("old protocol")
            for name in ("build.sh", "play_review.py", "play-review.pro"):
                (runtime / name).write_text(name)
            for name in ("go.mod", "go.sum", "android.jar", "d8.jar"):
                (root / name).write_text(name)
            with mock.patch.object(builder, "ROOT", root), mock.patch.object(builder, "run", return_value="go version fixture"):
                def key():
                    return builder.source_key(module, root / "android.jar", root / "d8.jar")
                original = key()
                java.write_text("new protocol")
                updated = key()
                self.assertNotEqual(original, updated)
                (root / "go.sum").write_text("updated dependency checksums")
                self.assertNotEqual(updated, key())

    def test_tool_build_keeps_module_cache_unchanged_and_never_caches_failure(self):
        for fail in (False, True):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                module = root / "module-cache"
                runtime = module / "internal/platform/android/runtime"
                runtime.mkdir(parents=True)
                for name in ("classes.dex", "classes.jar"):
                    (runtime / name).write_bytes(b"original runtime")
                    (runtime / name).chmod(0o444)
                (root / "go.mod").write_text("original project module")
                (root / "go.sum").write_text("original project checksums")
                selected_copy = []
                def rebuild(selected, destination, *args):
                    self.assertEqual(selected, module)
                    for name in ("classes.dex", "classes.jar"):
                        (destination / name).write_bytes(b"matching runtime")
                def run(command, **kwargs):
                    values = list(map(str, command))
                    if values[1] == "list":
                        return json.dumps({"Dir": str(module)})
                    if values[1] == "env":
                        return json.dumps({"GOHOSTOS": "windows" if os.name == "nt" else "linux", "GOHOSTARCH": "amd64"})
                    if values[1] == "mod":
                        selected_copy.append(Path(values[-1].split("=", 2)[2]))
                        self.assertNotEqual(selected_copy[-1], module)
                    if values[1] == "build":
                        copied = selected_copy[-1] / "internal/platform/android/runtime/classes.dex"
                        self.assertEqual(copied.read_bytes(), b"matching runtime")
                        if fail:
                            raise subprocess.CalledProcessError(1, command)
                        Path(values[values.index("-o") + 1]).write_bytes(b"compiled tool")
                    return ""
                with mock.patch.object(builder, "ROOT", root), \
                     mock.patch.object(builder, "android_tools", return_value=(root / "android.jar", root / "d8.jar")), \
                     mock.patch.object(builder, "jdk_home", return_value=root / "jdk"), \
                     mock.patch.object(builder, "source_key", return_value="source-key"), \
                     mock.patch.object(builder, "build_runtime", side_effect=rebuild) as compiled, \
                     mock.patch.object(builder, "run", side_effect=run):
                    if fail:
                        with self.assertRaises(subprocess.CalledProcessError):
                            builder.prepare_tool({})
                        self.assertFalse((root / ".nsgo/android-runtime/source-key").exists())
                    else:
                        tool = builder.prepare_tool({})
                        self.assertEqual(tool.read_bytes(), b"compiled tool")
                        self.assertEqual(builder.prepare_tool({}), tool)
                        self.assertEqual(compiled.call_count, 1)
                self.assertEqual((runtime / "classes.dex").read_bytes(), b"original runtime")
                self.assertEqual((root / "go.mod").read_text(), "original project module")
                self.assertFalse(list((root / ".nsgo/android-runtime").glob("prepare-*")))

    def test_javac_reads_runtime_sources_as_utf8(self):
        # JDK 17 defaults to the platform charset, which is GBK on Chinese Windows.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            module = root / "module"
            java = module / "internal/platform/android/java/dev/oneo/nsgo/WidgetRenderer.java"
            java.parent.mkdir(parents=True)
            java.write_text("class WidgetRenderer {}")
            (module / "internal/platform/android/runtime").mkdir(parents=True)
            destination = root / "out"
            destination.mkdir()
            captured = []
            def javac(command, **kwargs):
                argfile = Path(str(command[1]).removeprefix("@"))
                captured.extend(json.loads(line) for line in argfile.read_text(encoding="utf-8").splitlines())
                raise subprocess.CalledProcessError(1, command)
            with mock.patch.object(builder, "run", side_effect=javac):
                with self.assertRaises(subprocess.CalledProcessError):
                    builder.build_runtime(module, destination, root / "jdk", root / "android.jar", root / "d8.jar", {})
            self.assertIn("-encoding", captured)
            self.assertEqual(captured[captured.index("-encoding") + 1], "UTF-8")

    def test_old_java_home_does_not_hide_a_supported_compiler(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            suffix = ".exe" if os.name == "nt" else ""
            old, current = root / "old", root / "current"
            for directory in (old, current):
                (directory / "bin").mkdir(parents=True)
                for name in ("java", "javac"):
                    (directory / f"bin/{name}{suffix}").touch()
            def version(command, **kwargs):
                return "javac 1.8.0" if str(command[0]).startswith(str(old)) else "javac 21.0.1"
            with mock.patch.object(builder.shutil, "which", return_value=str(current / f"bin/javac{suffix}")), \
                 mock.patch.object(builder, "run", side_effect=version):
                self.assertEqual(builder.jdk_home({"JAVA_HOME": str(old)}), current.resolve())


if __name__ == "__main__":
    unittest.main()
