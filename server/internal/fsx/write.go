package fsx

import (
	"context"
	"errors"
	"os"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"
)

var writeSequence atomic.Uint64

// Write writes one regular file with optimistic concurrency.
func (w *Workspace) Write(ctx context.Context, path string, data []byte, opts WriteOptions) (WriteResult, error) {
	if err := w.check(); err != nil {
		return WriteResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return WriteResult{}, err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return WriteResult{}, err
	}
	if opts.Precondition > WriteMatch {
		return WriteResult{}, &PathError{Op: "write", Path: rel, Err: ErrInvalidArgument}
	}

	release, err := w.queue().acquire(ctx, "w:"+rel)
	if err != nil {
		return WriteResult{}, err
	}
	defer release()

	info, statErr := w.root().Lstat(rootName(rel))
	exists := statErr == nil
	if opts.Precondition == WriteCreate && exists {
		current := ""
		if info.Mode().IsRegular() {
			current = etagForInfoFresh(w.root(), rel, info, w.opts().MaxReadBytes)
		}
		return WriteResult{}, &ConflictError{Path: rel, CurrentETag: current}
	}
	if opts.Precondition == WriteMatch && !exists {
		return WriteResult{}, &ConflictError{Path: rel, Missing: true}
	}
	if exists {
		if info.Mode()&os.ModeSymlink != 0 {
			return WriteResult{}, &PathError{Op: "write", Path: rel, Err: ErrSymlink}
		}
		if !info.Mode().IsRegular() {
			return WriteResult{}, &PathError{Op: "write", Path: rel, Err: ErrNotFile}
		}
		if opts.Precondition == WriteMatch {
			current := etagForInfoFresh(w.root(), rel, info, w.opts().MaxReadBytes)
			if current != opts.ExpectedETag {
				return WriteResult{}, &ConflictError{Path: rel, CurrentETag: current}
			}
		}
	}

	mode := os.FileMode(0o666)
	if exists {
		mode = info.Mode().Perm()
	}
	temp := appendTempName(rel)
	written, err := w.writeTemp(ctx, temp, data, mode, opts.Sync || w.opts().SyncWrites)
	if err != nil {
		return WriteResult{}, err
	}
	var renameErr error
	for attempt := 0; attempt < 3; attempt++ {
		renameErr = w.root().Rename(rootName(temp), rootName(rel))
		if renameErr == nil {
			return w.finishWrite(rel, data, written)
		}
		if !renameFallbackError(renameErr) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	_ = w.root().Remove(rootName(temp))
	if !w.opts().DisableDirectWriteFallback && renameFallbackError(renameErr) {
		if fallbackErr := w.directWrite(ctx, rel, data, mode); fallbackErr == nil {
			return w.finishWrite(rel, data, written)
		}
	}
	return WriteResult{}, pathErr("write", rel, renameErr)
}

func (w *Workspace) writeTemp(ctx context.Context, rel string, data []byte, mode os.FileMode, syncFile bool) (int64, error) {
	file, err := w.root().OpenFile(rootName(rel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return 0, pathErr("write", rel, err)
	}
	if err := ctx.Err(); err != nil {
		_ = file.Close()
		_ = w.root().Remove(rootName(rel))
		return 0, err
	}
	written, writeErr := file.Write(data)
	if writeErr == nil && written != len(data) {
		writeErr = errors.New("short write")
	}
	if writeErr == nil && syncFile {
		writeErr = file.Sync()
	}
	closeErr := file.Close()
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		_ = w.root().Remove(rootName(rel))
		return int64(written), pathErr("write", rel, writeErr)
	}
	return int64(written), nil
}

func (w *Workspace) directWrite(ctx context.Context, rel string, data []byte, mode os.FileMode) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	file, err := w.root().OpenFile(rootName(rel), os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return pathErr("write", rel, err)
	}
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		return pathErr("write", rel, writeErr)
	}
	return nil
}

func (w *Workspace) finishWrite(rel string, data []byte, written int64) (WriteResult, error) {
	w.invalidateListingForPath(rel)
	etag := sha256ETag(data)
	if info, err := w.root().Stat(rootName(rel)); err == nil {
		w.etags().put(rel, info.Size(), info.ModTime().UnixNano(), etag)
		return WriteResult{Size: info.Size(), ETag: etag}, nil
	}
	return WriteResult{Size: written, ETag: etag}, nil
}

func appendTempName(rel string) string {
	dir := parentRel(rel)
	base := baseRel(rel)
	name := base + ".icode-write-" + strconv.Itoa(os.Getpid()) + "-" +
		strconv.FormatUint(writeSequence.Add(1), 10)
	return joinRel(dir, name)
}

func renameFallbackError(err error) bool {
	return errors.Is(err, syscall.EEXIST) || errors.Is(err, syscall.EPERM) ||
		errors.Is(err, syscall.EACCES) || errors.Is(err, syscall.ENOTEMPTY)
}
