package fsx

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Copy copies one file, directory tree, or contained symlink. The target must
// not exist. By default links are recreated as links; FollowSymlinks copies
// the contained target instead.
func (w *Workspace) Copy(ctx context.Context, from, to string, opts CopyOptions) error {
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
		return &PathError{Op: "copy", Path: target, Err: ErrInvalidArgument}
	}
	release, err := w.queue().acquireMany(ctx, []string{"w:" + source, "w:" + target})
	if err != nil {
		return err
	}
	defer release()

	sourceInfo, err := w.root().Lstat(rootName(source))
	if err != nil {
		return pathErr("copy", source, err)
	}
	if sourceInfo.IsDir() && isUnder(source, target) {
		return &PathError{Op: "copy", Path: target, Err: ErrInvalidArgument}
	}
	if _, err := w.root().Lstat(rootName(target)); err == nil {
		return &PathError{Op: "copy", Path: target, Err: ErrAlreadyExists}
	} else if !errors.Is(classifyError(err), ErrNotFound) {
		return pathErr("copy", target, err)
	}

	visited := make(map[string]bool)
	if err := w.copyEntry(ctx, source, target, opts, visited); err != nil {
		_ = w.root().RemoveAll(rootName(target))
		return err
	}
	w.etags().invalidatePrefix(target)
	w.invalidateListingForPath(target)
	return nil
}

func (w *Workspace) copyEntry(ctx context.Context, source, target string, opts CopyOptions, visited map[string]bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := w.root().Lstat(rootName(source))
	if err != nil {
		return pathErr("copy", source, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		if opts.FollowSymlinks {
			resolved, err := w.resolveLink(source)
			if err != nil {
				return err
			}
			if resolved == "." || isUnder(resolved, target) {
				return &PathError{Op: "copy", Path: source, Err: ErrSymlink}
			}
			resolvedInfo, err := w.root().Stat(rootName(resolved))
			if err != nil {
				return pathErr("copy", source, err)
			}
			if resolvedInfo.IsDir() {
				absolute := filepath.Join(w.Root(), filepath.FromSlash(resolved))
				if visited[absolute] {
					return &PathError{Op: "copy", Path: source, Err: ErrSymlink}
				}
				visited[absolute] = true
				defer delete(visited, absolute)
			}
			return w.copyEntry(ctx, resolved, target, opts, visited)
		}
		return w.copySymlink(source, target)
	}
	switch {
	case info.IsDir():
		return w.copyDirectory(ctx, source, target, info, opts, visited)
	case info.Mode().IsRegular():
		return w.copyFile(ctx, source, target, info)
	default:
		return &PathError{Op: "copy", Path: source, Err: ErrNotFile}
	}
}

func (w *Workspace) copyFile(ctx context.Context, source, target string, info os.FileInfo) error {
	src, err := w.root().Open(rootName(source))
	if err != nil {
		return pathErr("copy", source, err)
	}
	defer src.Close()

	dst, err := w.root().OpenFile(rootName(target), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return pathErr("copy", target, err)
	}
	_, copyErr := copyContext(ctx, dst, src)
	closeErr := dst.Close()
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr != nil {
		return pathErr("copy", target, copyErr)
	}
	if err := w.root().Chmod(rootName(target), info.Mode().Perm()); err != nil {
		return pathErr("copy", target, err)
	}
	_ = w.root().Chtimes(rootName(target), info.ModTime(), info.ModTime())
	return nil
}

func (w *Workspace) copyDirectory(ctx context.Context, source, target string, info os.FileInfo, opts CopyOptions, visited map[string]bool) error {
	if err := w.root().Mkdir(rootName(target), 0o777); err != nil {
		return pathErr("copy", target, err)
	}
	dir, err := w.root().Open(rootName(source))
	if err != nil {
		return pathErr("copy", source, err)
	}
	entries, readErr := dir.ReadDir(-1)
	_ = dir.Close()
	if readErr != nil {
		return pathErr("copy", source, readErr)
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		childSource := joinRel(source, entry.Name())
		childTarget := joinRel(target, entry.Name())
		if err := w.copyEntry(ctx, childSource, childTarget, opts, visited); err != nil {
			return err
		}
	}
	if err := w.root().Chmod(rootName(target), info.Mode().Perm()); err != nil {
		return pathErr("copy", target, err)
	}
	_ = w.root().Chtimes(rootName(target), info.ModTime(), info.ModTime())
	return nil
}

func (w *Workspace) copySymlink(source, target string) error {
	link, err := w.root().Readlink(rootName(source))
	if err != nil {
		return pathErr("copy", source, err)
	}
	if !containedLinkTarget(parentRel(source), link) {
		return &PathError{Op: "copy", Path: source, Err: ErrSymlink}
	}
	if err := w.root().Symlink(link, rootName(target)); err != nil {
		return pathErr("copy", target, err)
	}
	return nil
}

// resolveLink follows a contained link to a workspace-relative path.
func (w *Workspace) resolveLink(source string) (string, error) {
	absolute := filepath.Join(w.Root(), filepath.FromSlash(source))
	resolved, err := canonicalPath(absolute)
	if err != nil {
		return "", pathErr("copy", source, err)
	}
	rel, err := filepath.Rel(w.Root(), resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", &PathError{Op: "copy", Path: source, Err: ErrOutsideWorkspace}
	}
	return filepath.ToSlash(rel), nil
}

// containedLinkTarget reports whether a stored symlink target stays inside the
// workspace when resolved from linkDir.
func containedLinkTarget(linkDir, target string) bool {
	if target == "" || strings.HasPrefix(target, "/") || strings.Contains(target, `\`) {
		return false
	}
	if len(target) >= 2 && isASCIIAlpha(target[0]) && target[1] == ':' {
		return false
	}
	parts := strings.Split(linkDir, "/")
	if linkDir == "" {
		parts = nil
	}
	for _, segment := range strings.Split(target, "/") {
		switch segment {
		case "", ".":
			continue
		case "..":
			if len(parts) == 0 {
				return false
			}
			parts = parts[:len(parts)-1]
		default:
			parts = append(parts, segment)
		}
	}
	return true
}

func copyContext(ctx context.Context, dst io.Writer, src io.Reader) (int64, error) {
	buf := make([]byte, 32*1024)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return total, err
		}
		n, readErr := src.Read(buf)
		if n > 0 {
			written, writeErr := dst.Write(buf[:n])
			total += int64(written)
			if writeErr != nil {
				return total, writeErr
			}
			if written != n {
				return total, io.ErrShortWrite
			}
		}
		if readErr == io.EOF {
			return total, nil
		}
		if readErr != nil {
			return total, readErr
		}
	}
}
