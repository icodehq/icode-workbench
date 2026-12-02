package gitx

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// AreaBoth marks a path that is both staged and modified in the worktree.
const AreaBoth StatusArea = "both"

// ChangeFile is one changed path relative to a session baseline.
type ChangeFile struct {
	Path      string
	OldPath   string
	Status    ChangeStatus
	Area      StatusArea
	Origin    string // "tracked" | "untracked"
	Additions *int
	Deletions *int
	Binary    bool
	Symlink   bool
}

// ChangeSet is the changed-file list since a baseline.
type ChangeSet struct {
	BaseOID   string
	Files     []ChangeFile
	Total     int
	Truncated bool
}

var safeOIDPattern = regexp.MustCompile(`^[0-9a-f]{7,64}$`)

// Changes lists tracked and untracked changes since baseOID.
func (w *Worktree) Changes(ctx context.Context, baseOID string) (ChangeSet, error) {
	if !safeOIDPattern.MatchString(baseOID) {
		return ChangeSet{}, fmt.Errorf("%w: session baseline %q is not a commit id", ErrInvalidArgument, baseOID)
	}
	if err := w.assertBaseline(ctx, baseOID); err != nil {
		return ChangeSet{}, err
	}

	rawCmd := w.engine.cmd(ClassObserve, "changes raw",
		"diff", "--raw", "-z", "--no-abbrev", "-M", baseOID, "--")
	numstatCmd := w.engine.cmd(ClassObserve, "changes numstat",
		"diff", "--numstat", "-z", "-M", baseOID, "--")
	statusCmd := w.engine.cmd(ClassObserve, "changes status", "status", "--porcelain=v1", "-z")
	othersCmd := w.engine.cmd(ClassObserve, "changes untracked",
		"ls-files", "--others", "--exclude-standard", "-z")
	for _, cmd := range []*command{&rawCmd, &numstatCmd, &statusCmd, &othersCmd} {
		cmd.stdoutBudget = 8 << 20
	}

	outputs, err := w.parallelRead(ctx, []command{rawCmd, numstatCmd, statusCmd, othersCmd})
	if err != nil {
		return ChangeSet{}, err
	}

	tracked := parseRawZ(outputs[0])
	stats := parseNumstatZ(outputs[1])
	areas := parseStatusV1Z(outputs[2])
	untrackedPaths := parseOthersZ(outputs[3])

	files := make([]ChangeFile, 0, len(tracked)+len(untrackedPaths))
	for _, change := range tracked {
		area := areas[change.path]
		if area == "" {
			area = AreaStaged
		}
		file := ChangeFile{
			Path:    change.path,
			OldPath: change.oldPath,
			Status:  change.status,
			Area:    area,
			Origin:  "tracked",
			Symlink: change.newMode == "120000",
		}
		if stat, ok := stats[change.path]; ok {
			file.Additions = stat.additions
			file.Deletions = stat.deletions
			file.Binary = stat.binary
		}
		files = append(files, file)
	}

	counts := w.countUntracked(ctx, untrackedPaths)
	for _, path := range untrackedPaths {
		file := ChangeFile{
			Path:   path,
			Status: ChangeAdded,
			Area:   AreaUntracked,
			Origin: "untracked",
		}
		file.Symlink = w.isSymlink(path)
		if stat, ok := counts[path]; ok {
			file.Additions = stat.additions
			file.Deletions = stat.deletions
			file.Binary = stat.binary
		}
		files = append(files, file)
	}

	sortChangeFiles(files)
	total := len(files)
	truncated := false
	if total > w.engine.opts.ChangeFileLimit {
		files = files[:w.engine.opts.ChangeFileLimit]
		truncated = true
	}
	return ChangeSet{BaseOID: baseOID, Files: files, Total: total, Truncated: truncated}, nil
}

func (w *Worktree) assertBaseline(ctx context.Context, baseOID string) error {
	cmd := w.engine.cmd(ClassObserve, "baseline", "cat-file", "-e", baseOID+"^{commit}")
	cmd.stdoutBudget = 4096
	cmd = acceptsCodes(cmd, 1, 128)
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return fmt.Errorf("%w: session baseline %s is not available", ErrNotFound, baseOID)
	}
	return nil
}

// parallelRead runs the read commands concurrently and returns stdout in order.
func (w *Worktree) parallelRead(ctx context.Context, commands []command) ([]string, error) {
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	outputs := make([]string, len(commands))
	errs := make([]error, len(commands))
	var wg sync.WaitGroup
	for i := range commands {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			res, err := w.engine.run(runCtx, w.dir, commands[index])
			outputs[index] = res.Stdout
			errs[index] = err
			if err != nil {
				cancel()
			}
		}(i)
	}
	wg.Wait()

	var firstErr error
	for _, err := range errs {
		if err == nil || errors.Is(err, context.Canceled) {
			continue
		}
		firstErr = err
		break
	}
	if firstErr != nil {
		return nil, firstErr
	}
	for _, err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return outputs, nil
}

func (w *Worktree) isSymlink(relativePath string) bool {
	info, err := w.engine.opts.Host.Lstat(filepath.Join(w.dir, relativePath))
	if err != nil {
		return false
	}
	return info.Mode()&0o170000 == 0o120000
}

// countUntracked reads line counts for at most 50 untracked files, four at a
// time. Failures are silent.
func (w *Worktree) countUntracked(ctx context.Context, paths []string) map[string]numstat {
	const maxReads = 50
	const concurrency = 4
	if len(paths) > maxReads {
		paths = paths[:maxReads]
	}
	results := make(map[string]numstat)
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, concurrency)
	for _, path := range paths {
		if validateRelativePath(path) != nil {
			continue
		}
		wg.Add(1)
		go func(path string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			cmd := w.engine.cmd(ClassObserve, "untracked count",
				"diff", "--no-index", "--numstat", "--", "/dev/null", path)
			cmd.stdoutBudget = 4096
			cmd.allowTruncated = true
			cmd = acceptsCodes(cmd, 1)
			res, err := w.engine.run(ctx, w.dir, cmd)
			if err != nil {
				return
			}
			if stat, ok := parseSingleNumstat(res.Stdout); ok {
				mu.Lock()
				results[path] = stat
				mu.Unlock()
			}
		}(path)
	}
	wg.Wait()
	return results
}

func parseSingleNumstat(output string) (numstat, bool) {
	line := strings.SplitN(strings.TrimSpace(output), "\n", 2)[0]
	parts := strings.SplitN(line, "\t", 3)
	if len(parts) < 2 {
		return numstat{}, false
	}
	var stat numstat
	if parts[0] == "-" || parts[1] == "-" {
		stat.binary = true
		return stat, true
	}
	if additions, err := strconv.Atoi(parts[0]); err == nil {
		stat.additions = &additions
	}
	if deletions, err := strconv.Atoi(parts[1]); err == nil {
		stat.deletions = &deletions
	}
	return stat, true
}
