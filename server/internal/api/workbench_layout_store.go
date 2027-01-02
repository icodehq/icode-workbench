package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// WorkbenchLayoutRecord is the persisted owner-scoped Bots sidebar layout.
type WorkbenchLayoutRecord struct {
	Layout    WorkbenchLayout
	Revision  int64
	UpdatedAt time.Time
}

type workbenchLayoutValidationError struct {
	err error
}

func (e *workbenchLayoutValidationError) Error() string { return e.err.Error() }
func (e *workbenchLayoutValidationError) Unwrap() error { return e.err }

type workbenchLayoutConflictError struct {
	Current WorkbenchLayoutRecord
}

func (e *workbenchLayoutConflictError) Error() string {
	return "layout revision conflict"
}

type appliedWorkbenchLayoutOp struct {
	Op      workbenchLayoutOp
	Outcome workbenchLayoutOpOutcome
	OpID    string
}

type workbenchLayoutTxHook func(tx *sql.Tx, outcomes []appliedWorkbenchLayoutOp) error

func (s *store) getWorkbenchLayout(ctx context.Context, ownerID string) (WorkbenchLayoutRecord, bool, error) {
	var (
		layoutJSON string
		revision   int64
		updatedAt  int64
	)
	err := s.db.QueryRowContext(ctx, `SELECT layout_json, revision, updated_at
FROM workbench_layouts WHERE owner_id = ?`, ownerID).Scan(&layoutJSON, &revision, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return WorkbenchLayoutRecord{Layout: emptyWorkbenchLayout(), Revision: 0}, false, nil
	}
	if err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	layout, err := parseWorkbenchLayout([]byte(layoutJSON))
	if err != nil {
		return WorkbenchLayoutRecord{}, false, fmt.Errorf("stored workbench layout is invalid: %w", err)
	}
	return WorkbenchLayoutRecord{Layout: layout, Revision: revision, UpdatedAt: timeFromMS(updatedAt)}, true, nil
}

func workbenchLayoutOpAppliedTx(ctx context.Context, tx *sql.Tx, ownerID, opID string) (bool, error) {
	var one int
	err := tx.QueryRowContext(ctx, `SELECT 1 FROM workbench_layout_ops WHERE owner_id = ? AND op_id = ?`,
		ownerID, opID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func loadWorkbenchLayoutTx(ctx context.Context, tx *sql.Tx, ownerID string) (WorkbenchLayoutRecord, bool, error) {
	record := WorkbenchLayoutRecord{Layout: emptyWorkbenchLayout()}
	var (
		layoutJSON string
		revision   int64
		updatedAt  int64
	)
	err := tx.QueryRowContext(ctx, `SELECT layout_json, revision, updated_at
FROM workbench_layouts WHERE owner_id = ?`, ownerID).Scan(&layoutJSON, &revision, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return record, false, nil
	}
	if err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	layout, err := parseWorkbenchLayout([]byte(layoutJSON))
	if err != nil {
		return WorkbenchLayoutRecord{}, false, fmt.Errorf("stored workbench layout is invalid: %w", err)
	}
	record.Layout = layout
	record.Revision = revision
	record.UpdatedAt = timeFromMS(updatedAt)
	return record, true, nil
}

func saveWorkbenchLayoutTx(ctx context.Context, tx *sql.Tx, ownerID string, record WorkbenchLayoutRecord) error {
	data, err := jsonMarshalWorkbenchLayout(record.Layout)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO workbench_layouts
(owner_id, layout_json, revision, updated_at) VALUES (?, ?, ?, ?)
ON CONFLICT(owner_id) DO UPDATE SET
  layout_json = excluded.layout_json,
  revision = excluded.revision,
  updated_at = excluded.updated_at`,
		ownerID, string(data), record.Revision, ms(record.UpdatedAt))
	return err
}

func jsonMarshalWorkbenchLayout(layout WorkbenchLayout) ([]byte, error) {
	normalized := cloneWorkbenchLayout(layout)
	if normalized.Folders == nil {
		normalized.Folders = []WorkbenchFolder{}
	}
	if normalized.Root == nil {
		normalized.Root = []string{}
	}
	for index := range normalized.Folders {
		if normalized.Folders[index].Keys == nil {
			normalized.Folders[index].Keys = []string{}
		}
	}
	return json.Marshal(normalized)
}

// applyWorkbenchLayoutOps atomically validates baseRevision, deduplicates opIds,
// applies every op in order, and persists the resulting layout. It returns a
// *workbenchLayoutConflictError when baseRevision does not match.
func (s *store) applyWorkbenchLayoutOps(
	ctx context.Context,
	ownerID string,
	baseRevision int64,
	ops []workbenchLayoutOp,
	newFolderID func() string,
	now time.Time,
	hook workbenchLayoutTxHook,
) (WorkbenchLayoutRecord, []appliedWorkbenchLayoutOp, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return WorkbenchLayoutRecord{}, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	record, exists, err := loadWorkbenchLayoutTx(ctx, tx, ownerID)
	if err != nil {
		return WorkbenchLayoutRecord{}, nil, err
	}
	hasOpID := len(ops) > 0
	allApplied := hasOpID
	for _, op := range ops {
		if op.OpID == "" {
			hasOpID = false
			allApplied = false
			continue
		}
		applied, err := workbenchLayoutOpAppliedTx(ctx, tx, ownerID, op.OpID)
		if err != nil {
			return WorkbenchLayoutRecord{}, nil, err
		}
		if !applied {
			allApplied = false
		}
	}
	if baseRevision != record.Revision {
		if allApplied {
			return record, nil, nil
		}
		return WorkbenchLayoutRecord{}, nil, &workbenchLayoutConflictError{Current: record}
	}

	outcomes := make([]appliedWorkbenchLayoutOp, 0, len(ops))
	changed := false
	for _, op := range ops {
		if op.OpID != "" {
			applied, err := workbenchLayoutOpAppliedTx(ctx, tx, ownerID, op.OpID)
			if err != nil {
				return WorkbenchLayoutRecord{}, nil, err
			}
			if applied {
				continue
			}
		}
		outcome, err := applyWorkbenchLayoutOp(record.Layout, op, newFolderID)
		if err != nil {
			return WorkbenchLayoutRecord{}, nil, &workbenchLayoutValidationError{err: err}
		}
		if outcome.Changed {
			record.Layout = outcome.Layout
			record.Revision++
			changed = true
		}
		if op.OpID != "" {
			if _, err := tx.ExecContext(ctx, `INSERT INTO workbench_layout_ops
(owner_id, op_id, revision, created_at) VALUES (?, ?, ?, ?)`,
				ownerID, op.OpID, record.Revision, ms(now)); err != nil {
				return WorkbenchLayoutRecord{}, nil, err
			}
		}
		outcomes = append(outcomes, appliedWorkbenchLayoutOp{Op: op, Outcome: outcome, OpID: op.OpID})
	}
	if changed || (exists && len(outcomes) > 0) {
		record.UpdatedAt = now
		if err := saveWorkbenchLayoutTx(ctx, tx, ownerID, record); err != nil {
			return WorkbenchLayoutRecord{}, nil, err
		}
	}
	if hook != nil && len(outcomes) > 0 {
		if err := hook(tx, outcomes); err != nil {
			return WorkbenchLayoutRecord{}, nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return WorkbenchLayoutRecord{}, nil, err
	}
	return record, outcomes, nil
}

// seedWorkbenchLayout replaces or creates the layout only when the caller is
// allowed to seed it: absent layout with baseRevision 0/omitted, or an existing
// layout whose revision matches baseRevision.
func (s *store) seedWorkbenchLayout(
	ctx context.Context,
	ownerID string,
	baseRevision *int64,
	layout WorkbenchLayout,
	now time.Time,
) (WorkbenchLayoutRecord, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	defer func() { _ = tx.Rollback() }()

	record, exists, err := loadWorkbenchLayoutTx(ctx, tx, ownerID)
	if err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	if exists {
		if baseRevision == nil || *baseRevision != record.Revision {
			return WorkbenchLayoutRecord{}, false, &workbenchLayoutConflictError{Current: record}
		}
		record.Layout = layout
		record.Revision++
		record.UpdatedAt = now
		if err := saveWorkbenchLayoutTx(ctx, tx, ownerID, record); err != nil {
			return WorkbenchLayoutRecord{}, false, err
		}
		if err := tx.Commit(); err != nil {
			return WorkbenchLayoutRecord{}, false, err
		}
		return record, true, nil
	}
	if baseRevision != nil && *baseRevision != 0 {
		return WorkbenchLayoutRecord{}, false, &workbenchLayoutConflictError{Current: record}
	}
	record.Layout = layout
	record.Revision = 1
	record.UpdatedAt = now
	if err := saveWorkbenchLayoutTx(ctx, tx, ownerID, record); err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return WorkbenchLayoutRecord{}, false, err
	}
	return record, true, nil
}
