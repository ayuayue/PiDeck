//go:build !js && !android && !ios

package mobilehost

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"example.com/pideck/internal/remotewire"
)

const maxFileBytes = 1 << 20

func (h *Host) project(path string) (string, error) {
	if path == "" {
		path = h.cfg.Workspace
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(h.cfg.Workspace, path)
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(h.cfg.Workspace, path)
	if err != nil || !filepath.IsLocal(rel) {
		return "", errors.New("project is outside the local workspace")
	}
	dir, err := h.root.OpenRoot(rel)
	if err != nil {
		return "", err
	}
	_ = dir.Close()
	return path, nil
}

func (h *Host) projectRoot(project string) (*os.Root, error) {
	path, err := h.project(project)
	if err != nil {
		return nil, err
	}
	rel, err := filepath.Rel(h.cfg.Workspace, path)
	if err != nil {
		return nil, err
	}
	return h.root.OpenRoot(rel)
}

func (h *Host) files(w http.ResponseWriter, r *http.Request) {
	root, err := h.projectRoot(r.URL.Query().Get("project"))
	if err != nil {
		problem(w, 400, err)
		return
	}
	defer root.Close()
	files := []remotewire.File{}
	err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path != "." && d.IsDir() && strings.HasPrefix(d.Name(), ".") {
			return fs.SkipDir
		}
		if d.IsDir() || !d.Type().IsRegular() {
			return nil
		}
		if len(files) >= 3000 {
			return fs.SkipAll
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		files = append(files, remotewire.File{Path: filepath.ToSlash(path), Size: info.Size()})
		return nil
	})
	if err != nil {
		problem(w, 500, err)
		return
	}
	writeJSON(w, 200, struct {
		Files []remotewire.File `json:"files"`
	}{files})
}

func readFile(root *os.Root, path string) (remotewire.FileText, error) {
	if !filepath.IsLocal(path) || path == "." {
		return remotewire.FileText{}, errors.New("invalid workspace file path")
	}
	file, err := root.Open(path)
	if err != nil {
		return remotewire.FileText{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return remotewire.FileText{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileBytes {
		return remotewire.FileText{}, errors.New("only text files up to 1 MiB can be opened")
	}
	data, err := io.ReadAll(io.LimitReader(file, maxFileBytes+1))
	if err != nil {
		return remotewire.FileText{}, err
	}
	if len(data) > maxFileBytes || !utf8.Valid(data) || strings.ContainsRune(string(data), '\x00') {
		return remotewire.FileText{}, errors.New("file is not supported UTF-8 text")
	}
	hash := sha256.Sum256(data)
	return remotewire.FileText{Path: filepath.ToSlash(path), Text: string(data), Size: int64(len(data)), Revision: hex.EncodeToString(hash[:]), Writable: true}, nil
}

func (h *Host) file(w http.ResponseWriter, r *http.Request) {
	root, err := h.projectRoot(r.URL.Query().Get("project"))
	if err != nil {
		problem(w, 400, err)
		return
	}
	defer root.Close()
	out, err := readFile(root, r.URL.Query().Get("path"))
	if err != nil {
		problem(w, 400, err)
		return
	}
	writeJSON(w, 200, out)
}

func (h *Host) saveFile(w http.ResponseWriter, r *http.Request) {
	var body remotewire.FileWrite
	if err := decode(w, r, &body); err != nil {
		problem(w, 400, err)
		return
	}
	if len(body.Text) > maxFileBytes || !utf8.ValidString(body.Text) || strings.ContainsRune(body.Text, '\x00') {
		problem(w, 400, errors.New("file is not supported UTF-8 text"))
		return
	}
	root, err := h.projectRoot(body.Project)
	if err != nil {
		problem(w, 400, err)
		return
	}
	defer root.Close()
	current, err := readFile(root, body.Path)
	if err != nil {
		problem(w, 400, err)
		return
	}
	if body.Revision == "" || current.Revision != body.Revision {
		problem(w, 409, errors.New("file changed; reload before saving"))
		return
	}
	info, err := root.Lstat(body.Path)
	if err != nil {
		problem(w, 400, err)
		return
	}
	if !info.Mode().IsRegular() {
		problem(w, 400, errors.New("saving through a symbolic link is not supported"))
		return
	}
	temp := filepath.Join(filepath.Dir(body.Path), ".pideck-"+sessionID()+".tmp")
	out, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		problem(w, 500, err)
		return
	}
	defer root.Remove(temp)
	_, writeErr := io.WriteString(out, body.Text)
	syncErr := out.Sync()
	closeErr := out.Close()
	if err = errors.Join(writeErr, syncErr, closeErr); err != nil {
		problem(w, 500, err)
		return
	}
	// Recheck after preparing the replacement; do not overwrite a concurrent edit.
	latest, err := readFile(root, body.Path)
	if err != nil {
		problem(w, 409, err)
		return
	}
	if latest.Revision != body.Revision {
		problem(w, 409, errors.New("file changed; reload before saving"))
		return
	}
	if err = root.Rename(temp, body.Path); err != nil {
		problem(w, 500, err)
		return
	}
	updated, err := readFile(root, body.Path)
	if err != nil {
		problem(w, 500, err)
		return
	}
	writeJSON(w, 200, updated)
}
