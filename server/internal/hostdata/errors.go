package hostdata

import (
	"errors"
	"fmt"
	"strings"
)

var (
	// ErrNotFound means the requested row does not exist.
	ErrNotFound = errors.New("hostdata: not found")
	// ErrConflict means a uniqueness or primary-key constraint was violated.
	ErrConflict = errors.New("hostdata: conflict")
	// ErrForeignKey means a foreign-key constraint was violated.
	ErrForeignKey = errors.New("hostdata: foreign key violation")
	// ErrConstraint means another database constraint was violated.
	ErrConstraint = errors.New("hostdata: constraint violation")
	// ErrSchemaNewer means the database was written by a newer schema.
	ErrSchemaNewer = errors.New("hostdata: database schema is newer")
	// ErrInvalidPath means the database path is not safe to use.
	ErrInvalidPath = errors.New("hostdata: invalid database path")

	// ErrWorktreeNotReady means a worktree is not in a state that allows the
	// requested operation.
	ErrWorktreeNotReady = errors.New("hostdata: worktree is not ready")
	// ErrWorktreeHasSessions means a worktree still owns sessions.
	ErrWorktreeHasSessions = errors.New("hostdata: worktree has sessions")
	// ErrPrimaryWorktree means the operation is not allowed on the primary
	// checkout.
	ErrPrimaryWorktree = errors.New("hostdata: operation is not allowed on the primary worktree")
	// ErrInvalidState means a caller supplied an incompatible state.
	ErrInvalidState = errors.New("hostdata: invalid state")
)

func notFound(kind, id string) error {
	if id == "" {
		return fmt.Errorf("%w: %s", ErrNotFound, kind)
	}
	return fmt.Errorf("%w: %s %s", ErrNotFound, kind, id)
}

func mapSQLError(err error) error {
	if err == nil {
		return nil
	}
	message := strings.ToLower(err.Error())
	switch {
	case strings.Contains(message, "unique constraint failed"),
		strings.Contains(message, "constraint failed: unique"):
		return fmt.Errorf("%w: %v", ErrConflict, err)
	case strings.Contains(message, "foreign key constraint failed"):
		return fmt.Errorf("%w: %v", ErrForeignKey, err)
	case strings.Contains(message, "check constraint failed"),
		strings.Contains(message, "constraint failed: check"),
		strings.Contains(message, "not null constraint failed"):
		return fmt.Errorf("%w: %v", ErrConstraint, err)
	default:
		return err
	}
}

func rowsAffected(result interface{ RowsAffected() (int64, error) }, err error) (bool, error) {
	if err != nil {
		return false, mapSQLError(err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}
