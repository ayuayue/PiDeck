//go:build !js && !android && !ios

// Package orchstore persists orchestration facts in an independent versioned DB.
package orchstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"example.com/pideck/internal/orchestration"
	_ "modernc.org/sqlite"
)

type Store struct {
	db   *sql.DB
	lock *os.File
	mu   sync.Mutex
}

func Open(ctx context.Context, path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	lock, err := lockStore(path + ".lock")
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.ToSlash(path))
	if err != nil {
		unlockStore(lock)
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db, lock: lock}
	fail := func(err error) (*Store, error) { _ = s.Close(); return nil, err }
	var version int
	if err = db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fail(err)
	}
	if version > 1 {
		return fail(fmt.Errorf("orchestration store version %d is newer than this app", version))
	}
	for _, statement := range []string{
		"PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL", "PRAGMA foreign_keys=ON", "PRAGMA busy_timeout=5000",
		`CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, owner TEXT NOT NULL, grant_id TEXT NOT NULL, request_id TEXT NOT NULL, hash TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, body BLOB NOT NULL, UNIQUE(owner,grant_id,request_id))`,
		`CREATE INDEX IF NOT EXISTS tasks_grant ON tasks(owner,grant_id)`,
		`CREATE INDEX IF NOT EXISTS tasks_state ON tasks(state)`,
		`CREATE TABLE IF NOT EXISTS profiles (project TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(project,id))`,
		"PRAGMA user_version=1",
	} {
		if _, err = db.ExecContext(ctx, statement); err != nil {
			return fail(err)
		}
	}
	if err = os.Chmod(path, 0600); err != nil {
		return fail(err)
	}
	return s, nil
}
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lock == nil {
		return nil
	}
	err := s.db.Close()
	unlockStore(s.lock)
	s.lock = nil
	return err
}
func decode(raw []byte) (orchestration.Task, error) {
	var t orchestration.Task
	err := json.Unmarshal(raw, &t)
	return t, err
}
func (s *Store) Get(ctx context.Context, owner, id string) (orchestration.Task, error) {
	var raw []byte
	err := s.db.QueryRowContext(ctx, "SELECT body FROM tasks WHERE id=? AND owner=?", id, owner).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return orchestration.Task{}, orchestration.ErrNotFound
	}
	if err != nil {
		return orchestration.Task{}, err
	}
	return decode(raw)
}
func (s *Store) Create(ctx context.Context, t orchestration.Task, maxActive, maxTasks int) (orchestration.Task, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return t, false, err
	}
	defer tx.Rollback()
	var raw []byte
	err = tx.QueryRowContext(ctx, "SELECT body FROM tasks WHERE owner=? AND grant_id=? AND request_id=?", t.Scope.Owner, t.Scope.Grant, t.Configuration.Requested.RequestID).Scan(&raw)
	if err == nil {
		old, err := decode(raw)
		if err == nil && old.Hash != t.Hash {
			err = orchestration.ErrConflict
		}
		return old, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return t, false, err
	}
	var count, active int
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM tasks WHERE owner=? AND grant_id=?", t.Scope.Owner, t.Scope.Grant).Scan(&count); err != nil {
		return t, false, err
	}
	// Unknown executions retain capacity until a later explicit reconciliation
	// can establish termination. A restart is not evidence of process exit.
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM tasks WHERE state NOT IN ('completed','failed','cancelled')").Scan(&active); err != nil {
		return t, false, err
	}
	var projectActive int
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM tasks WHERE state NOT IN ('completed','failed','cancelled') AND json_extract(body,'$.scope.project')=?", t.Scope.Project).Scan(&projectActive); err != nil {
		return t, false, err
	}
	if count >= maxTasks || active >= maxActive || projectActive >= 2 {
		return t, false, orchestration.ErrBudget
	}
	if count > 0 {
		var first []byte
		if err = tx.QueryRowContext(ctx, "SELECT body FROM tasks WHERE owner=? AND grant_id=? ORDER BY rowid LIMIT 1", t.Scope.Owner, t.Scope.Grant).Scan(&first); err != nil {
			return t, false, err
		}
		previous, err := decode(first)
		if err != nil {
			return t, false, err
		}
		if previous.Scope.Project != t.Scope.Project {
			return t, false, orchestration.ErrConflict
		}
		t.Scope.Deadline = previous.Scope.Deadline
		if t.Deadline.After(t.Scope.Deadline) {
			t.Deadline = t.Scope.Deadline
		}
	}
	if !t.Deadline.After(time.Now()) {
		return t, false, orchestration.ErrBudget
	}
	raw, err = json.Marshal(t)
	if err != nil {
		return t, false, err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO tasks(id,owner,grant_id,request_id,hash,revision,state,body) VALUES(?,?,?,?,?,?,?,?)", t.ID, t.Scope.Owner, t.Scope.Grant, t.Configuration.Requested.RequestID, t.Hash, t.Revision, t.State, raw)
	if err != nil {
		return t, false, err
	}
	err = tx.Commit()
	return t, err == nil, err
}
func (s *Store) Save(ctx context.Context, t orchestration.Task) error {
	raw, err := json.Marshal(t)
	if err != nil {
		return err
	}
	result, err := s.db.ExecContext(ctx, "UPDATE tasks SET revision=?,state=?,body=? WHERE id=? AND owner=? AND revision=?", t.Revision, t.State, raw, t.ID, t.Scope.Owner, t.Revision-1)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		err = orchestration.ErrConflict
	}
	return err
}
func (s *Store) Recover(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, "SELECT body FROM tasks WHERE state NOT IN ('completed','failed','cancelled','outcome_unknown')")
	if err != nil {
		return err
	}
	var pending []orchestration.Task
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			break
		}
		t, e := decode(raw)
		if e != nil {
			err = e
			break
		}
		pending = append(pending, t)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return err
	}
	for _, t := range pending {
		t.State = orchestration.Unknown
		t.Stopped = false
		t.Error = "host restarted with an unresolved execution; prompt was not replayed"
		t.Revision++
		t.UpdatedAt = time.Now().UTC()
		raw, err := json.Marshal(t)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE tasks SET state=?,revision=?,body=? WHERE id=?", t.State, t.Revision, raw, t.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *Store) Profiles(ctx context.Context, project string) ([]orchestration.Profile, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT body FROM profiles WHERE project=? ORDER BY id", project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	profiles := []orchestration.Profile{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		var p orchestration.Profile
		if err = json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
		profiles = append(profiles, p)
	}
	return profiles, rows.Err()
}

// SaveProfile is optimistic: updates must name the revision being replaced.
func (s *Store) SaveProfile(ctx context.Context, p orchestration.Profile) (orchestration.Profile, error) {
	if p.ID == "" || len(p.ID) > 128 || p.Project == "" || len(p.Purpose) > 1024 || p.Revision < 0 {
		return p, errors.New("invalid execution profile")
	}
	_, err := orchestration.Resolve(orchestration.Scope{Owner: "validate", Grant: "validate", Project: p.Project, Deadline: time.Now().Add(time.Minute)}, orchestration.Request{RequestID: "validate", Prompt: "validate", Selection: p.Selection}, nil, orchestration.Selection{})
	if err != nil {
		return p, err
	}
	previous := p.Revision
	p.Revision++
	raw, err := json.Marshal(p)
	if err != nil {
		return p, err
	}
	var result sql.Result
	if previous == 0 {
		result, err = s.db.ExecContext(ctx, "INSERT INTO profiles(project,id,revision,body) VALUES(?,?,?,?) ON CONFLICT DO NOTHING", p.Project, p.ID, p.Revision, raw)
	} else {
		result, err = s.db.ExecContext(ctx, "UPDATE profiles SET revision=?,body=? WHERE project=? AND id=? AND revision=?", p.Revision, raw, p.Project, p.ID, previous)
	}
	if err != nil {
		return p, err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		err = orchestration.ErrConflict
	}
	return p, err
}
