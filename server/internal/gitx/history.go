package gitx

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

const logPrettyFormat = "%H\x1f%h\x1f%P\x1f%an\x1f%ae\x1f%at\x1f%D\x1f%s\x1e"

const (
	rangeFileLimit = 5_000
	blameLineLimit = 50_000
	fileSizeLimit  = 2 << 20
)

// RangeFile is one file in a revision range comparison.
type RangeFile struct {
	Path      string
	OldPath   string
	Status    ChangeStatus
	Additions *int
	Deletions *int
	Binary    bool
}

// RangeFiles is the file list between two revisions.
type RangeFiles struct {
	FromOID     string
	ToOID       string
	CommitCount int
	Files       []RangeFile
	Truncated   bool
}

// LogOptions controls a log read.
type LogOptions struct {
	Limit int
	Skip  int
	Ref   string
	Path  string
}

// LogEntry is one commit in a log page.
type LogEntry struct {
	OID         string
	ShortOID    string
	Parents     []string
	Author      string
	AuthorEmail string
	AuthoredAt  int64
	Refs        []string
	Subject     string
}

// LogPage is a page of history plus branch context.
type LogPage struct {
	Branch   string
	HeadOID  string
	Upstream string
	Ahead    int
	Behind   int
	Commits  []LogEntry
	HasMore  bool
	NextSkip int
}

// CommitDetail is one commit's metadata and changed files.
type CommitDetail struct {
	OID         string
	ShortOID    string
	Parents     []string
	Author      string
	AuthorEmail string
	AuthoredAt  int64
	Subject     string
	Body        string
	ParentOID   string
	Files       []RangeFile
	Additions   int
	Deletions   int
	Truncated   bool
}

// Log reads a page of history for the repository anchor.
func (r *Repository) Log(ctx context.Context, opts LogOptions) (LogPage, error) {
	return r.logAt(ctx, r.root, opts)
}

// Log reads a page of history for this checkout.
func (w *Worktree) Log(ctx context.Context, opts LogOptions) (LogPage, error) {
	return w.repo.logAt(ctx, w.dir, opts)
}

func (r *Repository) logAt(ctx context.Context, dir string, opts LogOptions) (LogPage, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	skip := opts.Skip
	if skip < 0 {
		skip = 0
	}
	if skip > 100_000 {
		skip = 100_000
	}
	if opts.Ref != "" {
		if err := validateRev(opts.Ref); err != nil {
			return LogPage{}, err
		}
	}
	if opts.Path != "" {
		if err := validateRelativePath(opts.Path); err != nil {
			return LogPage{}, err
		}
	}

	var page LogPage
	branch, detached, branchErr := r.engine.currentBranch(ctx, dir)
	if branchErr != nil {
		return LogPage{}, branchErr
	}
	if detached {
		page.Branch = "HEAD"
	} else {
		page.Branch = branch
	}

	headRes, err := r.engine.run(ctx, dir,
		acceptsCodes(r.engine.cmd(ClassObserve, "head", "rev-parse", "--verify", "HEAD"), 1, 128))
	if err != nil {
		return LogPage{}, err
	}
	if headRes.ExitCode != 0 {
		page.NextSkip = skip
		return page, nil // unborn repository
	}
	page.HeadOID = strings.TrimSpace(headRes.Stdout)

	upRes, err := r.engine.run(ctx, dir,
		acceptsCodes(r.engine.cmd(ClassObserve, "upstream",
			"rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"), 1, 128))
	if err != nil {
		return LogPage{}, err
	}
	if upRes.ExitCode == 0 {
		page.Upstream = strings.TrimSpace(upRes.Stdout)
	}
	if page.Upstream != "" {
		countOut, countErr := r.engine.runText(ctx, dir,
			r.engine.cmd(ClassObserve, "ahead-behind", "rev-list", "--left-right", "--count", page.Upstream+"...HEAD"))
		if countErr == nil {
			page.Behind, page.Ahead = parseAheadBehindCounts(countOut)
		}
	}

	args := []string{
		"log", "--no-color",
		fmt.Sprintf("-n%d", limit+1),
		fmt.Sprintf("--skip=%d", skip),
		"--date=unix",
		"--pretty=format:" + logPrettyFormat,
	}
	if opts.Ref != "" {
		args = append(args, opts.Ref)
	}
	args = append(args, "--")
	if opts.Path != "" {
		args = append(args, opts.Path)
	}
	out, err := r.engine.runText(ctx, dir, r.engine.cmd(ClassObserve, "log", args...))
	if err != nil {
		return LogPage{}, err
	}
	commits := parseLogOutput(out)
	if len(commits) > limit {
		page.HasMore = true
		commits = commits[:limit]
	}
	page.Commits = commits
	page.NextSkip = skip + len(commits)
	return page, nil
}

// parseAheadBehindCounts parses `rev-list --left-right --count A...B`; the left
// count is how far B is behind A, the right count is ahead.
func parseAheadBehindCounts(output string) (behind, ahead int) {
	fields := strings.Fields(output)
	if len(fields) != 2 {
		return 0, 0
	}
	behind, _ = strconv.Atoi(fields[0])
	ahead, _ = strconv.Atoi(fields[1])
	return behind, ahead
}

// CommitDetail reads one commit's metadata and files against its first parent.
func (r *Repository) CommitDetail(ctx context.Context, oid string) (CommitDetail, error) {
	return r.CommitDetailWithParent(ctx, oid, "")
}

// CommitDetailWithParent reads one commit's metadata and files against an
// explicit parent or revision. An empty parent selects the first parent (or the
// empty tree for a root commit), which is the default history detail.
func (r *Repository) CommitDetailWithParent(ctx context.Context, oid, parent string) (CommitDetail, error) {
	if err := validateOID(oid); err != nil {
		return CommitDetail{}, err
	}
	out, err := r.engine.runText(ctx, r.root, r.engine.cmd(ClassObserve, "show",
		"show", "-s", "--no-patch", "--no-color",
		"--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%s%x00%B", oid))
	if err != nil {
		return CommitDetail{}, err
	}
	meta := parseCommitMetadata(out)
	if meta == nil {
		return CommitDetail{}, fmt.Errorf("%w: commit %s", ErrNotFound, oid)
	}
	parentOID := EmptyTreeOID
	detailParent := ""
	switch {
	case parent == "":
		if len(meta.Parents) > 0 {
			parentOID = meta.Parents[0]
			detailParent = parentOID
		}
	case parent == EmptyTreeOID:
		// Keep the empty tree as the comparison base; ParentOID stays empty so
		// callers see a root-style comparison.
	default:
		resolved, resolveErr := r.ResolveCommit(ctx, parent)
		if resolveErr != nil {
			return CommitDetail{}, resolveErr
		}
		parentOID = resolved
		detailParent = resolved
	}
	files, err := r.RangeFiles(ctx, parentOID, meta.OID)
	if err != nil {
		return CommitDetail{}, err
	}
	detail := CommitDetail{
		OID:         meta.OID,
		ShortOID:    meta.ShortOID,
		Parents:     meta.Parents,
		Author:      meta.Author,
		AuthorEmail: meta.AuthorEmail,
		AuthoredAt:  meta.AuthoredAt,
		Subject:     meta.Subject,
		Body:        meta.Body,
		ParentOID:   detailParent,
		Files:       files.Files,
		Truncated:   files.Truncated,
	}
	for _, file := range files.Files {
		if file.Additions != nil {
			detail.Additions += *file.Additions
		}
		if file.Deletions != nil {
			detail.Deletions += *file.Deletions
		}
	}
	return detail, nil
}

// RangeFiles compares two revisions. EmptyTreeOID is accepted as an endpoint.
func (r *Repository) RangeFiles(ctx context.Context, from, to string) (RangeFiles, error) {
	fromOID, err := r.resolveRevisionOrEmptyTree(ctx, from)
	if err != nil {
		return RangeFiles{}, err
	}
	toOID, err := r.resolveRevisionOrEmptyTree(ctx, to)
	if err != nil {
		return RangeFiles{}, err
	}

	nameCmd := r.engine.cmd(ClassObserve, "range names",
		"diff", "--name-status", "-z", "-M", fromOID, toOID, "--")
	nameCmd.stdoutBudget = 8 << 20
	numCmd := r.engine.cmd(ClassObserve, "range numstat",
		"diff", "--numstat", "-z", "-M", fromOID, toOID, "--")
	numCmd.stdoutBudget = 8 << 20
	nameRes, err := r.engine.run(ctx, r.root, nameCmd)
	if err != nil {
		return RangeFiles{}, err
	}
	numRes, err := r.engine.run(ctx, r.root, numCmd)
	if err != nil {
		return RangeFiles{}, err
	}

	files := parseNameStatusZ(nameRes.Stdout)
	attachNumstat(files, parseNumstatZ(numRes.Stdout))

	result := RangeFiles{FromOID: fromOID, ToOID: toOID, Files: files}
	if fromOID != EmptyTreeOID && toOID != EmptyTreeOID {
		if countText, countErr := r.engine.runText(ctx, r.root,
			r.engine.cmd(ClassObserve, "range count", "rev-list", "--count", fromOID+".."+toOID)); countErr == nil {
			result.CommitCount, _ = strconv.Atoi(strings.TrimSpace(countText))
		}
	}
	if len(result.Files) > rangeFileLimit {
		result.Files = result.Files[:rangeFileLimit]
		result.Truncated = true
	}
	return result, nil
}
