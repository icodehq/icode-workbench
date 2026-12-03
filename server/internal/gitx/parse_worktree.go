package gitx

import "strings"

// WorktreeInfo is one entry of `git worktree list --porcelain`.
type WorktreeInfo struct {
	Path     string
	Head     string
	Branch   string
	Bare     bool
	Detached bool
	Locked   string
	Prunable string
}

// parseWorktreeList parses porcelain worktree records. The format is
// line-based (no -z) to stay within the Git 2.25 floor.
func parseWorktreeList(output string) []WorktreeInfo {
	var entries []WorktreeInfo
	var current *WorktreeInfo
	commit := func() {
		if current != nil {
			entries = append(entries, *current)
		}
		current = nil
	}
	for _, rawLine := range strings.Split(output, "\n") {
		line := strings.TrimSuffix(rawLine, "\r")
		if line == "" {
			commit()
			continue
		}
		if strings.HasPrefix(line, "worktree ") {
			commit()
			current = &WorktreeInfo{Path: line[len("worktree "):]}
			continue
		}
		if current == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "HEAD "):
			current.Head = line[len("HEAD "):]
		case strings.HasPrefix(line, "branch "):
			ref := line[len("branch "):]
			current.Branch = strings.TrimPrefix(ref, "refs/heads/")
		case line == "bare":
			current.Bare = true
		case line == "detached":
			current.Detached = true
		case line == "locked":
			// Keep Locked non-empty even when Git omits a reason, so callers
			// can distinguish a locked worktree from an unlocked one.
			current.Locked = "locked"
		case strings.HasPrefix(line, "locked "):
			current.Locked = line[len("locked "):]
		case line == "prunable":
			current.Prunable = ""
		case strings.HasPrefix(line, "prunable "):
			current.Prunable = line[len("prunable "):]
		}
	}
	commit()
	return entries
}
