package workspace

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/gitx"
)

const (
	// WorkerBranchPrefix names branches generated for repository workers.
	WorkerBranchPrefix = "icode/"
	// maxWorkerSlugLength bounds the slug part of a generated worker branch.
	maxWorkerSlugLength = 40
	// maxSuggestedBranchAttempts bounds collision suffixes (-2, -3, ...).
	maxSuggestedBranchAttempts = 20
)

// SlugifyWorkerTitle turns a worker title into a branch-name slug: lowercase
// ASCII a-z0-9, runs of other characters collapse to "-", trimmed, at most 40
// characters. Titles with no ASCII letters or digits fall back to "worker".
func SlugifyWorkerTitle(title string) string {
	var b strings.Builder
	pendingDash := false
	for _, r := range title {
		if r >= 'A' && r <= 'Z' {
			r += 'a' - 'A'
		}
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			if pendingDash && b.Len() > 0 {
				if b.Len() >= maxWorkerSlugLength {
					break
				}
				b.WriteByte('-')
			}
			pendingDash = false
			if b.Len() >= maxWorkerSlugLength {
				break
			}
			b.WriteRune(r)
			continue
		}
		pendingDash = true
	}
	slug := strings.Trim(b.String(), "-")
	if slug == "" {
		return "worker"
	}
	return slug
}

// WorkerBranchBase is the preferred branch name for a new worker worktree
// before collision suffixes are applied.
func WorkerBranchBase(title string) string {
	return WorkerBranchPrefix + SlugifyWorkerTitle(title)
}

func suggestedBranchCandidates(base string) []string {
	candidates := make([]string, 0, maxSuggestedBranchAttempts)
	candidates = append(candidates, base)
	for n := 2; n <= maxSuggestedBranchAttempts; n++ {
		candidates = append(candidates, fmt.Sprintf("%s-%d", base, n))
	}
	return candidates
}

func pickAvailableBranch(ctx context.Context, repo *gitx.Repository, base string) (string, error) {
	if err := repo.CheckRefFormat(ctx, base, false); err != nil {
		return "", fmt.Errorf("%w: invalid branch %q", ErrInvalidRequest, base)
	}
	for _, candidate := range suggestedBranchCandidates(base) {
		err := branchAvailable(ctx, repo, candidate)
		if err == nil {
			return candidate, nil
		}
		if !errors.Is(err, ErrBranchExists) {
			return "", err
		}
	}
	return "", fmt.Errorf("%w: %s and its -2..-%d suffixes are already in use",
		ErrBranchExists, base, maxSuggestedBranchAttempts)
}
