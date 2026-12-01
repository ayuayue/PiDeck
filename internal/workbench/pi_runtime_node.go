//go:build !js && !android && !ios

package workbench

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const piNodeVersion = "24.22.3"

type piNodeDistribution struct {
	platform string
	checksum string
}

// Checksums come from https://nodejs.org/dist/v24.22.3/SHASUMS256.txt.
var piNodeDistributions = map[string]piNodeDistribution{
	"windows/amd64": {"win-x64", "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"},
	"windows/arm64": {"win-arm64", "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14"},
	"darwin/amd64":  {"darwin-x64", "977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7"},
	"darwin/arm64":  {"darwin-arm64", "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd"},
	"linux/amd64":   {"linux-x64", "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2"},
	"linux/arm64":   {"linux-arm64", "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8"},
}

func piNodePath(dir string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(dir, "node", "node.exe")
	}
	return filepath.Join(dir, "node", "bin", "node")
}

func piNpmPath(dir string) string {
	root := filepath.Join(dir, "node")
	if runtime.GOOS != "windows" {
		root = filepath.Join(root, "lib")
	}
	return filepath.Join(root, "node_modules", "npm", "bin", "npm-cli.js")
}

func installPiNode(ctx context.Context, dir string, dist piNodeDistribution) error {
	prefix := "node-v" + piNodeVersion + "-" + dist.platform
	windows := strings.HasPrefix(dist.platform, "win-")
	ext := ".tar.gz"
	if windows {
		ext = ".zip"
	}
	archive := filepath.Join(dir, prefix+ext)
	defer os.Remove(archive)
	url := "https://nodejs.org/dist/v" + piNodeVersion + "/" + prefix + ext
	if err := downloadPiNode(ctx, url, archive, dist.checksum); err != nil {
		return err
	}
	root := filepath.Join(dir, "node")
	if windows {
		return unpackPiNodeZip(archive, prefix+"/", root)
	}
	if err := unpackPiNodeTar(archive, prefix+"/", root); err != nil {
		return err
	}
	for _, tool := range []string{"npm", "npx"} {
		target := "../lib/node_modules/npm/bin/" + tool + "-cli.js"
		if err := os.Symlink(target, filepath.Join(root, "bin", tool)); err != nil {
			return err
		}
	}
	return nil
}

func downloadPiNode(ctx context.Context, url, archive, checksum string) error {
	const maxArchive = 96 << 20
	body, err := openPiDownload(ctx, appHTTPLongClient, url)
	if err != nil {
		return err
	}
	defer body.Close()
	file, err := os.OpenFile(archive, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(file, hash), io.LimitReader(body, maxArchive+1))
	if err := errors.Join(copyErr, file.Close()); err != nil {
		return err
	}
	if size > maxArchive || fmt.Sprintf("%x", hash.Sum(nil)) != checksum {
		return errors.New("Node.js download checksum mismatch")
	}
	return nil
}

func unpackPiNodeZip(archive, prefix, root string) error {
	zipFile, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer zipFile.Close()
	for _, file := range zipFile.File {
		rel, ok := strings.CutPrefix(file.Name, prefix)
		if !ok || !file.Mode().IsRegular() {
			continue
		}
		if rel != "node.exe" && rel != "npm.cmd" && rel != "npx.cmd" && !strings.HasPrefix(rel, "node_modules/npm/") {
			continue
		}
		data, err := file.Open()
		if err != nil {
			return err
		}
		if err := errors.Join(writePiNodeFile(root, rel, 0o644, data), data.Close()); err != nil {
			return err
		}
	}
	return nil
}

func unpackPiNodeTar(archive, prefix, root string) error {
	file, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := gzip.NewReader(file)
	if err != nil {
		return err
	}
	defer data.Close()
	tarFile := tar.NewReader(data)
	for {
		entry, err := tarFile.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		rel, ok := strings.CutPrefix(entry.Name, prefix)
		if !ok || entry.Typeflag != tar.TypeReg {
			continue
		}
		if rel != "bin/node" && !strings.HasPrefix(rel, "lib/node_modules/npm/") {
			continue
		}
		mode := 0o644 | os.FileMode(entry.Mode)&0o111
		if err := writePiNodeFile(root, rel, mode, tarFile); err != nil {
			return err
		}
	}
}

func writePiNodeFile(root, rel string, mode os.FileMode, data io.Reader) error {
	local, err := filepath.Localize(rel)
	if err != nil || local == "." {
		return fmt.Errorf("invalid Node.js archive path %q", rel)
	}
	dest := filepath.Join(root, local)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	file, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(file, data)
	return errors.Join(copyErr, file.Close())
}
