//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func writeManagedPiLauncher(dir, version string) (string, error) {
	bin := filepath.Join(dir, "bin")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(bin, piLauncherName())
	launcher := `#!/bin/sh
unset NODE_OPTIONS NODE_PATH
bin=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
exec "$bin/../node/bin/node" "$bin/pi-launcher.cjs" "$@"
`
	if runtime.GOOS == "windows" {
		launcher = strings.ReplaceAll(`@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
"%~dp0..\node\node.exe" "%~dp0pi-launcher.cjs" %*
exit /b %errorlevel%
`, "\n", "\r\n")
	}
	if err := os.WriteFile(path, []byte(launcher), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(bin, "pi-launcher.cjs"), []byte(managedPiLauncherJS), 0o600); err != nil {
		return "", err
	}
	marker, err := json.Marshal(map[string]any{
		"kind": "pi-managed-install", "schemaVersion": 1, "layout": "releases-v1",
		"entrypoint": map[string]string{"type": "script", "path": path},
	})
	if err != nil {
		return "", err
	}
	install := filepath.Join(dir, "install")
	if err := os.WriteFile(filepath.Join(install, "managed-install.json"), marker, 0o600); err != nil {
		return "", err
	}
	return path, os.WriteFile(filepath.Join(install, "current-version"), []byte(version+"\n"), 0o600)
}

const managedPiLauncherJS = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const install = path.resolve(__dirname, "../install");
const version = fs.readFileSync(path.join(install, "current-version"), "utf8").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid managed Pi version");
const pkgPath = path.join(install, "releases", version, "node_modules", "` + piNpmPackage + `");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgPath, "package.json"), "utf8"));
const entrypoint = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.pi;
if (!entrypoint) throw new Error("Pi package has no CLI entry point");
const cli = path.resolve(pkgPath, entrypoint);
const relative = path.relative(pkgPath, cli);
if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid Pi CLI path");

const pathKey = process.platform === "win32"
  ? Object.keys(process.env).find(key => key.toLowerCase() === "path") || "Path"
  : "PATH";
process.env[pathKey] = [path.dirname(process.execPath), __dirname, process.env[pathKey]].filter(Boolean).join(path.delimiter);
process.env.PI_MANAGED_INSTALL_ROOT = install;
process.env.npm_config_cache = path.resolve(__dirname, "../../npm-cache");
process.env.npm_config_userconfig = path.join(install, "user.npmrc");
process.env.npm_config_globalconfig = path.join(install, "global.npmrc");
process.argv[1] = cli;
import(pathToFileURL(cli).href).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
`
