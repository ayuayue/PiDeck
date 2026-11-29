#!/usr/bin/env python3
"""Check the real, explicitly selected pi CLI without model calls or user config."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pi-cli", type=Path, required=True)
    parser.add_argument("--node", default="node")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    cli = args.pi_cli.resolve()
    extension = Path(__file__).resolve().parents[1] / "extensions/mobile_phone.mjs"
    with tempfile.TemporaryDirectory(prefix="pideck-pi-rpc-") as directory:
        root = Path(directory)
        # Deliberately omit inherited provider credentials and all pi/project settings.
        environment = {key: value for key, value in os.environ.items()
                       if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"}}
        environment.update({"HOME": str(root), "USERPROFILE": str(root), "APPDATA": str(root),
                            "LOCALAPPDATA": str(root), "PI_CODING_AGENT_DIR": str(root / "agent"),
                            "PIDECK_PHONE_URL": "http://127.0.0.1:18790", "PIDECK_PHONE_TOKEN": secrets.token_urlsafe(32)})
        identifier = str(uuid.uuid4())
        session = root / (identifier + ".jsonl")
        session.write_text(json.dumps({"type": "session", "version": 3, "id": identifier,
                                       "cwd": str(root), "timestamp": "2026-11-28T00:00:00.000Z"}) + "\n", encoding="utf-8")
        probe = root / "probe.mjs"
        probe.write_text('export default function(pi) { pi.on("session_start", () => { console.error("PIDECK_PHONE_LOADED=" + Number(pi.getAllTools().some(t => t.name === "phone"))); }); }\n', encoding="utf-8")
        command = [args.node, str(cli), "--mode", "rpc", "--session", str(session), "--no-extensions",
                   "--no-skills", "--no-prompt-templates", "--no-themes", "--extension", str(extension), "--extension", str(probe)]
        request = json.dumps({"type": "get_state", "id": "runtime-smoke"}) + "\n"
        result = subprocess.run(command, input=request, cwd=root, env=environment, capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=30, check=False)
        responses = []
        for line in result.stdout.splitlines():
            try:
                responses.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        state = next((value for value in responses if value.get("id") == "runtime-smoke"), None)
        if result.returncode or not state or not state.get("success"):
            raise RuntimeError(f"real pi RPC startup failed: {result.stderr[-4000:]} / {result.stdout[-2000:]}")
        if state["data"]["sessionId"] != identifier:
            raise RuntimeError("real pi did not preserve the prepared session ID")
        if Path(state["data"]["sessionFile"]).resolve() != session:
            raise RuntimeError("real pi selected a different session file")
        if "PIDECK_PHONE_LOADED=1" not in result.stderr:
            raise RuntimeError(f"phone extension was not registered by real pi: {result.stderr[-4000:]}")
        report = {"realPiRpcStartup": True, "sessionIdentity": True, "sessionFile": True,
                  "phoneExtensionRegistered": True, "modelRequestSent": False}
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
