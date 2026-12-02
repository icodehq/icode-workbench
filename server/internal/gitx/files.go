package gitx

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

// FileContent is a blob read at a revision or index stage.
type FileContent struct {
	OID      string
	Text     string
	Binary   bool
	TooLarge bool
}

// ConflictContent is the base/ours/theirs content of an unmerged path.
type ConflictContent struct {
	Base   *FileContent
	Ours   *FileContent
	Theirs *FileContent
}

// FileAtRevision reads a file from a revision (repository anchored).
func (r *Repository) FileAtRevision(ctx context.Context, rev, path string) (FileContent, error) {
	if err := validateRelativePath(path); err != nil {
		return FileContent{}, err
	}
	oid, err := r.ResolveCommit(ctx, rev)
	if err != nil {
		return FileContent{}, err
	}
	return r.fileContentAtExpr(ctx, r.root, oid+":"+path, oid, path)
}

// IndexFile reads the stage-0 blob for a path from the worktree index.
func (w *Worktree) IndexFile(ctx context.Context, path string) (FileContent, error) {
	if err := validateRelativePath(path); err != nil {
		return FileContent{}, err
	}
	entries, err := w.lsFilesStage(ctx, path)
	if err != nil {
		return FileContent{}, err
	}
	for _, entry := range entries {
		if entry.stage == 0 {
			return w.repo.fileContentAtExpr(ctx, w.dir, entry.oid, entry.oid, path)
		}
	}
	return FileContent{}, fmt.Errorf("%w: %s has no stage-0 entry", ErrNotFound, path)
}

// ConflictFile reads ours/theirs (and base when present) for an unmerged path.
func (w *Worktree) ConflictFile(ctx context.Context, path string) (ConflictContent, error) {
	if err := validateRelativePath(path); err != nil {
		return ConflictContent{}, err
	}
	entries, err := w.lsFilesStage(ctx, path)
	if err != nil {
		return ConflictContent{}, err
	}
	var baseOID, oursOID, theirsOID string
	for _, entry := range entries {
		switch entry.stage {
		case 1:
			baseOID = entry.oid
		case 2:
			oursOID = entry.oid
		case 3:
			theirsOID = entry.oid
		}
	}
	if oursOID == "" || theirsOID == "" {
		return ConflictContent{}, fmt.Errorf("%w: %s is not an unmerged path", ErrNotFound, path)
	}
	content := ConflictContent{}
	if baseOID != "" {
		base, baseErr := w.repo.fileContentAtExpr(ctx, w.dir, baseOID, baseOID, path)
		if baseErr == nil {
			content.Base = &base
		}
	}
	ours, oursErr := w.repo.fileContentAtExpr(ctx, w.dir, oursOID, oursOID, path)
	if oursErr != nil {
		return ConflictContent{}, oursErr
	}
	theirs, theirsErr := w.repo.fileContentAtExpr(ctx, w.dir, theirsOID, theirsOID, path)
	if theirsErr != nil {
		return ConflictContent{}, theirsErr
	}
	content.Ours = &ours
	content.Theirs = &theirs
	return content, nil
}

type indexEntry struct {
	oid   string
	stage int
	path  string
}

func (w *Worktree) lsFilesStage(ctx context.Context, path string) ([]indexEntry, error) {
	cmd := w.engine.cmd(ClassObserve, "ls-files stage", "ls-files", "--stage", "-z", "--", path)
	cmd.stdoutBudget = 1 << 20
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return nil, err
	}
	return parseLsFilesStage(res.Stdout), nil
}

func parseLsFilesStage(output string) []indexEntry {
	var entries []indexEntry
	for _, record := range strings.Split(output, "\x00") {
		if record == "" {
			continue
		}
		meta, path, ok := strings.Cut(record, "\t")
		if !ok {
			continue
		}
		fields := strings.Fields(meta)
		if len(fields) < 3 {
			continue
		}
		stage, err := strconv.Atoi(fields[2])
		if err != nil {
			continue
		}
		entries = append(entries, indexEntry{oid: fields[1], stage: stage, path: path})
	}
	return entries
}

// fileContentAtExpr reads a blob, applying Git filters for the anchor checkout.
// expr is a cat-file object expression: "<blob-oid>" or "<commit>:<path>".
func (r *Repository) fileContentAtExpr(ctx context.Context, dir, expr, oid, path string) (FileContent, error) {
	sizeCmd := r.engine.cmd(ClassObserve, "cat-file size", "cat-file", "-s", expr)
	sizeCmd.stdoutBudget = 4096
	sizeCmd = acceptsCodes(sizeCmd, 1, 128)
	sizeRes, err := r.engine.run(ctx, dir, sizeCmd)
	if err != nil {
		return FileContent{}, err
	}
	if sizeRes.ExitCode != 0 {
		return FileContent{}, fmt.Errorf("%w: %s at %s", ErrNotFound, path, oid)
	}
	size, parseErr := strconv.Atoi(strings.TrimSpace(sizeRes.Stdout))
	if parseErr != nil {
		return FileContent{}, fmt.Errorf("%w: Git reported no size for %s", ErrInvalidArgument, path)
	}
	if size > fileSizeLimit {
		return FileContent{OID: oid, TooLarge: true}, nil
	}

	cmd := r.engine.cmd(ClassObserve, "cat-file blob",
		"cat-file", "--filters", "--path="+path, expr)
	cmd.stdoutBudget = fileSizeLimit + 64<<10
	cmd.allowTruncated = true
	res, err := r.engine.run(ctx, dir, cmd)
	if err != nil {
		return FileContent{}, err
	}
	text := res.Stdout
	binary := strings.IndexByte(text, 0) >= 0
	if binary {
		text = ""
	}
	return FileContent{OID: oid, Text: text, Binary: binary}, nil
}
