//go:build !js && !android && !ios

package orchstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"example.com/pideck/internal/orchestration"
)

func migrateWorkflows(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, owner TEXT NOT NULL, grant_id TEXT NOT NULL, request_id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, body BLOB NOT NULL, UNIQUE(owner,grant_id,request_id))`,
		`CREATE INDEX IF NOT EXISTS workflows_state ON workflows(state)`,
		"PRAGMA user_version=3",
	} {
		if _, err = tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) GetWorkflow(ctx context.Context, owner, id string) (orchestration.Workflow, error) {
	var run orchestration.Workflow
	var raw []byte
	err := s.db.QueryRowContext(ctx, "SELECT body FROM workflows WHERE id=? AND owner=?", id, owner).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		err = orchestration.ErrNotFound
	}
	if err == nil {
		err = json.Unmarshal(raw, &run)
	}
	return run, err
}

// RecentWorkflows lists the desktop operator's project history, including
// runs previously started by session-scoped tools.
func (s *Store) RecentWorkflows(ctx context.Context, project string, limit int) ([]orchestration.Workflow, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT body FROM workflows WHERE json_extract(body,'$.scope.project')=? ORDER BY rowid DESC LIMIT ?", project, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var runs []orchestration.Workflow
	for rows.Next() {
		var raw []byte
		var run orchestration.Workflow
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &run); err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

func (s *Store) SaveWorkflow(ctx context.Context, run orchestration.Workflow) error {
	raw, err := json.Marshal(run)
	if err != nil {
		return err
	}
	result, err := s.db.ExecContext(ctx, "UPDATE workflows SET revision=?,state=?,body=? WHERE id=? AND owner=? AND revision=?", run.Revision, run.State, raw, run.ID, run.Scope.Owner, run.Revision-1)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return orchestration.ErrConflict
	}
	return err
}

// Admission is all-or-nothing: frozen configurations, node identities and all
// budget reservations commit before the scheduler may claim the first step.
func (s *Store) CreateWorkflow(ctx context.Context, run orchestration.Workflow, tasks []orchestration.Task, maxTasks int) (orchestration.Workflow, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return run, false, err
	}
	defer tx.Rollback()
	var raw []byte
	err = tx.QueryRowContext(ctx, "SELECT body FROM workflows WHERE owner=? AND grant_id=? AND request_id=?", run.Scope.Owner, run.Scope.Grant, run.RequestID).Scan(&raw)
	if err == nil {
		var previous orchestration.Workflow
		err = json.Unmarshal(raw, &previous)
		if err == nil && previous.Hash != run.Hash {
			err = orchestration.ErrConflict
		}
		return previous, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return run, false, err
	}
	if len(tasks) < 2 || len(tasks) != len(run.Nodes) {
		return run, false, errors.New("invalid workflow reservation")
	}
	var active int
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM workflows WHERE state NOT IN ('completed','failed','cancelled','outcome_unknown')").Scan(&active); err != nil {
		return run, false, err
	}
	if active >= 8 {
		return run, false, orchestration.ErrBudget
	}
	if err = admitGrant(ctx, tx, &tasks[0], len(tasks), maxTasks); err != nil {
		return run, false, err
	}
	run.Scope, run.Deadline = tasks[0].Scope, tasks[0].Deadline
	for i := range tasks {
		if tasks[i].State != orchestration.Pending || tasks[i].ID != run.Nodes[i].TaskID || tasks[i].WorkflowID != run.ID {
			return run, false, errors.New("invalid pending workflow task")
		}
		tasks[i].Scope, tasks[i].Deadline = run.Scope, run.Deadline
		if err = insertTask(ctx, tx, tasks[i]); err != nil {
			return run, false, err
		}
	}
	raw, err = json.Marshal(run)
	if err != nil {
		return run, false, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO workflows(id,owner,grant_id,request_id,revision,state,body) VALUES(?,?,?,?,?,?,?)", run.ID, run.Scope.Owner, run.Scope.Grant, run.RequestID, run.Revision, run.State, raw); err != nil {
		return run, false, err
	}
	err = tx.Commit()
	return run, err == nil, err
}

func (s *Store) ActivateTask(ctx context.Context, task orchestration.Task, maxActive int) (orchestration.Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return task, err
	}
	defer tx.Rollback()
	if err = executionCapacity(ctx, tx, task.Scope.Project, maxActive); err != nil {
		return task, err
	}
	task.State, task.Revision, task.UpdatedAt = orchestration.Queued, task.Revision+1, time.Now().UTC()
	raw, err := json.Marshal(task)
	if err != nil {
		return task, err
	}
	result, err := tx.ExecContext(ctx, "UPDATE tasks SET state=?,revision=?,body=? WHERE id=? AND owner=? AND state=? AND revision=?", task.State, task.Revision, raw, task.ID, task.Scope.Owner, orchestration.Pending, task.Revision-1)
	if err != nil {
		return task, err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		err = orchestration.ErrConflict
	}
	if err != nil {
		return task, err
	}
	return task, tx.Commit()
}

func recoverWorkflows(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, "SELECT body FROM workflows WHERE state NOT IN ('completed','failed','cancelled','outcome_unknown')")
	if err != nil {
		return err
	}
	var pending []orchestration.Workflow
	for rows.Next() {
		var raw []byte
		var run orchestration.Workflow
		if err = rows.Scan(&raw); err != nil {
			break
		}
		if err = json.Unmarshal(raw, &run); err != nil {
			break
		}
		pending = append(pending, run)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return err
	}
	for _, run := range pending {
		run.State, run.Error, run.Revision, run.UpdatedAt = orchestration.Unknown, "host restarted; workflow was not replayed", run.Revision+1, time.Now().UTC()
		raw, err := json.Marshal(run)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE workflows SET state=?,revision=?,body=? WHERE id=?", run.State, run.Revision, raw, run.ID); err != nil {
			return err
		}
	}
	return nil
}
