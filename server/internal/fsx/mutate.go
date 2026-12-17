package fsx

import (
	"context"
	"errors"
	"os"
)

// Create makes one empty file or one directory. It never overwrites.
func (w *Workspace) Create(ctx context.Context, path string, kind Kind) (Stat, error) {
	if err := w.check(); err != nil {
		return Stat{}, err
	}
	if err := ctx.Err(); err != nil {
		return Stat{}, err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return Stat{}, err
	}
	if kind != KindFile && kind != KindDirectory {
		return Stat{}, &PathError{Op: "create", Path: rel, Err: ErrInvalidArgument}
	}

	release, err := w.queue().acquire(ctx, "w:"+rel)
	if err != nil {
		return Stat{}, err
	}
	defer release()

	if kind == KindDirectory {
		if err := w.root().Mkdir(rootName(rel), 0o777); err != nil {
			return Stat{}, pathErr("create", rel, err)
		}
	} else {
		file, err := w.root().OpenFile(rootName(rel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if err != nil {
			return Stat{}, pathErr("create", rel, err)
		}
		if err := file.Close(); err != nil {
			return Stat{}, pathErr("create", rel, err)
		}
	}
	w.etags().invalidate(rel)
	w.invalidateListingForPath(rel)
	return w.Stat(ctx, rel)
}

// Rename renames or moves one path. A genuine collision is refused; a
// case-only rename on a case-insensitive filesystem is allowed.
func (w *Workspace) Rename(ctx context.Context, from, to string) error {
	if err := w.check(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	source, err := validatePath(from, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return err
	}
	target, err := validatePath(to, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return err
	}
	if source == target {
		return nil
	}

	release, err := w.queue().acquireMany(ctx, []string{"w:" + source, "w:" + target})
	if err != nil {
		return err
	}
	defer release()

	sourceInfo, err := w.root().Lstat(rootName(source))
	if err != nil {
		return pathErr("rename", source, err)
	}
	if sourceInfo.IsDir() && isUnder(source, target) {
		return &PathError{Op: "rename", Path: target, Err: ErrInvalidArgument}
	}
	if targetInfo, err := w.root().Lstat(rootName(target)); err == nil {
		if !os.SameFile(sourceInfo, targetInfo) {
			return &PathError{Op: "rename", Path: target, Err: ErrAlreadyExists}
		}
	} else if !errors.Is(classifyError(err), ErrNotFound) {
		return pathErr("rename", target, err)
	}
	if err := w.root().Rename(rootName(source), rootName(target)); err != nil {
		return pathErr("rename", source, err)
	}
	w.etags().invalidatePrefix(source)
	w.etags().invalidate(target)
	w.invalidateListingForPath(source)
	w.invalidateListingForPath(target)
	return nil
}

// Remove deletes one path. The workspace root cannot be removed.
func (w *Workspace) Remove(ctx context.Context, path string, opts RemoveOptions) error {
	if err := w.check(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return err
	}

	release, err := w.queue().acquire(ctx, "w:"+rel)
	if err != nil {
		return err
	}
	defer release()

	if _, statErr := w.root().Lstat(rootName(rel)); statErr != nil {
		if opts.MissingOK && errors.Is(classifyError(statErr), ErrNotFound) {
			return nil
		}
		return pathErr("remove", rel, statErr)
	}

	var removeErr error
	if opts.Recursive {
		removeErr = w.root().RemoveAll(rootName(rel))
	} else {
		removeErr = w.root().Remove(rootName(rel))
	}
	if removeErr != nil {
		if opts.MissingOK && errors.Is(classifyError(removeErr), ErrNotFound) {
			return nil
		}
		return pathErr("remove", rel, removeErr)
	}
	w.etags().invalidatePrefix(rel)
	w.invalidateListingForPath(rel)
	return nil
}
