"""Device-runner isolation and explicit emulator transport regression tests."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_android_runtime_device as runner


class DeviceRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        root = Path(self.temporary.name)
        avd_home, output = root / "avds", root / "output"
        (avd_home / "test-only.avd").mkdir(parents=True)
        output.mkdir()
        self.args = SimpleNamespace(avd="test-only", avd_home=avd_home, output=output,
                                    sdk=root / "sdk", device="emulator-5580")
        self.adb = ["adb-test", "-s", self.args.device]

    def run_main(self, extra=(), report=None, command_error=None):
        apk = self.args.output / "runtime.apk"
        apk.write_bytes(b"runtime-fixture")
        (apk.parent / "PiDeck-Runtime-debug.keystore").write_bytes(b"test-only")
        def command(command, **kwargs):
            values = list(map(str, command))
            if "link" in values:
                with zipfile.ZipFile(values[values.index("-o") + 1], "w"):
                    pass
            elif "com.android.tools.r8.D8" in values:
                (Path(values[values.index("--output") + 1]) / "classes.dex").write_bytes(b"dex")
            elif "sign" in values:
                Path(values[values.index("--out") + 1]).write_bytes(b"test-apk")
            elif "instrument" in values:
                if command_error is not None:
                    raise command_error
                if "-r" in values:
                    return report or "INSTRUMENTATION_RESULT: stream=PIDECK_RUNTIME_TESTS_PASSED=8\n\nINSTRUMENTATION_CODE: -1\n"
                return "PIDECK_RUNTIME_TESTS_PASSED=8\n"
            return ""
        argv = ["runner", "--apk", str(apk), "--sdk", str(self.args.sdk), "--java-home", str(self.args.sdk),
                "--device", self.args.device, "--avd", self.args.avd, "--avd-home", str(self.args.avd_home),
                "--output", str(self.args.output), *extra]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(runner, "run", side_effect=command), \
             mock.patch.object(runner.builder, "java_tool", return_value=Path("java")), \
             mock.patch.object(runner, "device_session", return_value=contextlib.nullcontext()), \
             contextlib.redirect_stdout(io.StringIO()):
            return runner.main()

    def test_main_preserves_raw_instrumentation_finish_code(self):
        self.assertEqual(self.run_main(), 0)
        self.assertIn("INSTRUMENTATION_CODE: -1", (self.args.output / "instrumentation.txt").read_text())
        self.assertTrue((self.args.output / "instrumentation.json").is_file())

    def test_phone_ui_report_preserves_basic_acceptance(self):
        basic = self.args.output / "instrumentation.txt"
        basic.write_text("existing-basic-report")
        basic_apk = self.args.output / "PiDeck-Runtime-instrumentation.apk"
        basic_apk.write_bytes(b"existing-basic-apk")
        report = "INSTRUMENTATION_RESULT: stream=PIDECK_PHONE_UI_TESTS_PASSED=7\n\nINSTRUMENTATION_CODE: -1\n"
        self.assertEqual(self.run_main(["--phone-ui"], report), 0)
        self.assertEqual(basic.read_text(), "existing-basic-report")
        self.assertEqual(basic_apk.read_bytes(), b"existing-basic-apk")
        self.assertEqual((self.args.output / "phone-ui.txt").read_text(), report)
        binding = json.loads((self.args.output / "phone-ui.json").read_text())
        self.assertEqual(binding["expectedChecks"], 7)
        self.assertTrue((self.args.output / "PiDeck-Runtime-phone-ui.apk").is_file())

    def test_phone_ui_rejects_a_different_pass_count(self):
        report = "INSTRUMENTATION_RESULT: stream=PIDECK_PHONE_UI_TESTS_PASSED=70\n\nINSTRUMENTATION_CODE: -1\n"
        with self.assertRaisesRegex(RuntimeError, "did not pass"):
            self.run_main(["--phone-ui"], report)

    def test_phone_ui_timeout_keeps_failure_diagnostics(self):
        error = runner.subprocess.TimeoutExpired("am instrument", 120)
        with self.assertRaisesRegex(RuntimeError, "did not pass"):
            self.run_main(["--phone-ui"], command_error=error)
        self.assertIn("INSTRUMENTATION_COMMAND_FAILED", (self.args.output / "phone-ui.txt").read_text())
        self.assertTrue((self.args.output / "phone-ui-anr.txt").is_file())
        self.assertTrue((self.args.output / "phone-ui-logcat.txt").is_file())

    def test_unmanaged_emulator_is_never_exposed(self):
        self.args.avd = None
        with mock.patch.object(runner, "run") as calls, mock.patch.object(runner.subprocess, "Popen") as launch:
            with self.assertRaisesRegex(RuntimeError, "managed disposable"):
                with runner.device_session(self.args, self.adb):
                    self.fail("an unmanaged emulator was exposed")
            calls.assert_not_called()
            launch.assert_not_called()

    def test_existing_emulator_is_never_replaced(self):
        with mock.patch.object(runner, "run", return_value="emulator-5580 device\n"), mock.patch.object(runner.subprocess, "Popen") as launch:
            with self.assertRaisesRegex(RuntimeError, "already running"):
                with runner.device_session(self.args, self.adb):
                    self.fail("unexpected session")
            launch.assert_not_called()

    def test_unavailable_port_prevents_emulator_launch(self):
        with mock.patch.object(runner, "run", return_value="List of devices attached\n"), \
             mock.patch.object(runner.socket, "socket") as socket_factory, \
             mock.patch.object(runner.subprocess, "Popen") as launch:
            socket_factory.return_value.__enter__.return_value.bind.side_effect = PermissionError(10013, "port excluded")
            launch.return_value.poll.return_value = 1
            with self.assertRaisesRegex(RuntimeError, "port 5580 unavailable"):
                with runner.device_session(self.args, self.adb):
                    self.fail("unavailable port was accepted")
            launch.assert_not_called()

    def transport(self, actual_name):
        def run(command, **kwargs):
            if command[-1] == "devices":
                return "List of devices attached\n"
            if "getprop" in command:
                return actual_name if command[-1] == "ro.boot.qemu.avd_name" else "1"
            return ""
        return run

    @contextlib.contextmanager
    def mocked_session(self, actual_name):
        process = mock.Mock(pid=12345)
        process.poll.return_value = None
        with mock.patch.object(runner, "run", side_effect=self.transport(actual_name)) as calls, \
             mock.patch.object(runner.subprocess, "Popen", return_value=process), \
             mock.patch.object(runner.subprocess, "run"), \
             mock.patch.object(runner, "isolated_adb", return_value=contextlib.nullcontext((["adb-test", "-P", "40123"], {}))), \
             mock.patch.object(runner.socket, "socket"), \
             mock.patch.object(runner.threading, "Event"):
            yield calls

    def test_private_transport_is_verified_before_session_is_exposed(self):
        with self.mocked_session("test-only") as calls:
            with runner.device_session(self.args, self.adb):
                self.assertEqual(self.adb, ["adb-test", "-P", "40123", "-s", "emulator-5580"])
            properties = [c.args[0] for c in calls.call_args_list if "getprop" in c.args[0]]
            self.assertTrue(properties)
            self.assertTrue(all(c[:3] == ["adb-test", "-P", "40123"] for c in properties))
            self.assertTrue(any(c.args[0][-2:] == ["emu", "kill"] for c in calls.call_args_list))

    def test_each_session_uses_fresh_temporary_guest_data(self):
        directories = []
        for phone_ui in (False, True):
            self.args.phone_ui = phone_ui
            with self.mocked_session("test-only"):
                with runner.device_session(self.args, self.adb):
                    command = runner.subprocess.Popen.call_args.args[0]
                    self.assertIn("-datadir", command)
                    data = Path(command[command.index("-datadir") + 1])
                    self.assertTrue(data.is_dir())
                    self.assertTrue(data.is_relative_to(self.args.output))
                    self.assertNotEqual(data, self.args.avd_home / "test-only.avd")
                    self.assertIn("-data", command)
                    self.assertEqual(Path(command[command.index("-data") + 1]), data / "userdata.img")
                    self.assertEqual(Path(command[command.index("-cache") + 1]), data / "cache.img")
                    self.assertEqual(command[command.index("-memory") + 1], "4096" if phone_ui else "2560")
                    self.assertEqual(command[command.index("-cores") + 1], "4" if phone_ui else "2")
                    directories.append(data)
                self.assertFalse(data.exists())
        self.assertNotEqual(*directories)

    def test_wrong_avd_is_not_exposed_or_rebooted(self):
        with self.mocked_session("some-other-avd") as calls:
            with self.assertRaisesRegex(ValueError, "requested disposable AVD"):
                with runner.device_session(self.args, self.adb):
                    self.fail("unverified device was exposed")
            self.assertFalse(any("reboot" in c.args[0] or c.args[0][-2:] == ["emu", "kill"] for c in calls.call_args_list))

    def test_isolated_adb_uses_temporary_keys_and_only_stops_owned_server(self):
        process = mock.Mock()
        process.poll.return_value = None
        with mock.patch.object(runner, "run") as calls, \
             mock.patch.object(runner.socket, "socket") as sockets, \
             mock.patch.object(runner.socket, "create_connection"), \
             mock.patch.object(runner.subprocess, "Popen", return_value=process) as launch:
            sockets.return_value.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 40123)
            with runner.isolated_adb(self.args, "adb-test") as (base, environment):
                self.assertEqual(base, ["adb-test", "-H", "127.0.0.1", "-P", "40123"])
                preferences = Path(environment["ANDROID_USER_HOME"])
                self.assertEqual(preferences.parent.parent, self.args.output)
                self.assertEqual(Path(environment["ADB_VENDOR_KEYS"]), preferences / "adbkey")
                self.assertEqual(environment["ADB_SERVER_SOCKET"], "tcp:40123")
                command = launch.call_args.args[0]
                self.assertEqual(command[command.index("-L") + 1], "tcp:40123")
                self.assertNotIn("-a", command)
                self.assertIn("--one-device", command)
            process.terminate.assert_called_once()
            self.assertFalse(preferences.exists())
            self.assertFalse(any("kill-server" in c.args[0] for c in calls.call_args_list))


if __name__ == "__main__":
    unittest.main()
