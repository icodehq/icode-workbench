package workspace

import (
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// Repository is a repository plus its current availability.
type Repository struct {
	ID            string
	Path          string
	PathKey       string
	Name          string
	DefaultBranch string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	Available     bool
	Problem       string
	Preparation   *PreparationView
}

// PreparationView is a repository's first-commit preparation state.
type PreparationView struct {
	State     string
	Phase     string
	Detail    string
	ErrorCode string
	Error     string
	Attempts  int
}

// Worktree is a worktree plus observed Git state.
type Worktree struct {
	ID          string
	RepoID      string
	Kind        hostdata.WorktreeKind
	Path        string
	PathKey     string
	Branch      string
	BaseRef     string
	BaseOID     string
	State       hostdata.WorktreeState
	StateDetail string
	Locked      bool
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// Branch is one local branch.
type Branch struct {
	Name     string
	FullName string
	OID      string
	Head     bool
	Local    bool
}
