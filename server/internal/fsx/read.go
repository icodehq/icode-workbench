package fsx

import (
	"context"
	"fmt"
	"io"
	"math"
)

// Read reads one regular file. Files above MaxReadBytes return TooLarge with no
// data instead of an error; binary files return Binary with no data.
func (w *Workspace) Read(ctx context.Context, path string) (Content, error) {
	if err := w.check(); err != nil {
		return Content{}, err
	}
	if err := ctx.Err(); err != nil {
		return Content{}, err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return Content{}, err
	}

	file, err := w.root().Open(rootName(rel))
	if err != nil {
		return Content{}, pathErr("read", rel, err)
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return Content{}, pathErr("read", rel, err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		_ = file.Close()
		return Content{}, &PathError{Op: "read", Path: rel, Err: ErrNotFile}
	}

	maxRead := w.opts().MaxReadBytes
	if info.Size() > maxRead {
		_ = file.Close()
		return Content{
			Path:     rel,
			Size:     info.Size(),
			ETag:     statETag(info),
			TooLarge: true,
		}, nil
	}

	data, err := io.ReadAll(io.LimitReader(file, maxRead+1))
	after, statErr := file.Stat()
	_ = file.Close()
	if err != nil {
		return Content{}, pathErr("read", rel, err)
	}
	if int64(len(data)) > maxRead {
		size := info.Size()
		if statErr == nil {
			size = after.Size()
		}
		return Content{
			Path:     rel,
			Size:     size,
			ETag:     statETag(info),
			TooLarge: true,
		}, nil
	}
	if statErr == nil {
		info = after
	}

	etag := sha256ETag(data)
	w.etags().put(rel, info.Size(), info.ModTime().UnixNano(), etag)
	binary := looksBinary(data, w.opts().BinarySniffBytes)
	content := Content{
		Path: rel,
		Size: info.Size(),
		ETag: etag,
	}
	if binary {
		content.Binary = true
	} else {
		content.Data = data
		content.MissingTrailingNewline = len(data) > 0 && data[len(data)-1] != '\n'
	}
	return content, nil
}

// Stat returns metadata for a path. Symlinks contained by the root are
// followed; the root itself is a directory.
func (w *Workspace) Stat(ctx context.Context, path string) (Stat, error) {
	if err := w.check(); err != nil {
		return Stat{}, err
	}
	if err := ctx.Err(); err != nil {
		return Stat{}, err
	}
	rel, err := validatePath(path, true, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return Stat{}, err
	}
	info, err := w.root().Stat(rootName(rel))
	if err != nil {
		return Stat{}, pathErr("stat", rel, err)
	}
	resolved, err := resolvedRelPath(w.Root(), rel)
	if err != nil {
		return Stat{}, pathErr("stat", rel, err)
	}
	if info.IsDir() {
		return Stat{
			Path:             rel,
			Kind:             KindDirectory,
			Size:             info.Size(),
			ETag:             statETag(info),
			ModifiedAtMillis: modifiedMillis(info),
			ResolvedPath:     resolved,
		}, nil
	}
	if !info.Mode().IsRegular() {
		return Stat{}, &PathError{Op: "stat", Path: rel, Err: ErrNotFile}
	}
	return Stat{
		Path:             rel,
		Kind:             KindFile,
		Size:             info.Size(),
		ETag:             etagForInfo(w.root(), rel, info, w.opts().MaxReadBytes, w.etags()),
		ModifiedAtMillis: modifiedMillis(info),
		ResolvedPath:     resolved,
	}, nil
}

func looksBinary(data []byte, sniff int) bool {
	if sniff <= 0 {
		sniff = len(data)
	}
	limit := len(data)
	if limit > sniff {
		limit = sniff
	}
	for i := 0; i < limit; i++ {
		if data[i] == 0 {
			return true
		}
	}
	return false
}

// ReadLimited reads at most max bytes of a regular file and returns the raw
// data regardless of binary content. Files above max return TooLarge with no
// data instead of an error. It is used for bounded binary previews; the normal
// text Read keeps its binary/UTF-8 policy.
func (w *Workspace) ReadLimited(ctx context.Context, path string, max int64) (Content, error) {
	if max <= 0 {
		return Content{}, fmt.Errorf("%w: max must be positive", ErrInvalidArgument)
	}
	if err := w.check(); err != nil {
		return Content{}, err
	}
	if err := ctx.Err(); err != nil {
		return Content{}, err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return Content{}, err
	}

	file, err := w.root().Open(rootName(rel))
	if err != nil {
		return Content{}, pathErr("read", rel, err)
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return Content{}, pathErr("read", rel, err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		_ = file.Close()
		return Content{}, &PathError{Op: "read", Path: rel, Err: ErrNotFile}
	}
	if info.Size() > max {
		_ = file.Close()
		return Content{
			Path:     rel,
			Size:     info.Size(),
			ETag:     statETag(info),
			TooLarge: true,
		}, nil
	}

	data, err := io.ReadAll(io.LimitReader(file, max+1))
	after, statErr := file.Stat()
	_ = file.Close()
	if err != nil {
		return Content{}, pathErr("read", rel, err)
	}
	if int64(len(data)) > max {
		size := info.Size()
		if statErr == nil {
			size = after.Size()
		}
		return Content{
			Path:     rel,
			Size:     size,
			ETag:     statETag(info),
			TooLarge: true,
		}, nil
	}
	if statErr == nil {
		info = after
	}

	etag := sha256ETag(data)
	w.etags().put(rel, info.Size(), info.ModTime().UnixNano(), etag)
	return Content{
		Path: rel,
		Data: data,
		Size: info.Size(),
		ETag: etag,
	}, nil
}

// ReadRange reads at most length bytes starting at offset from one regular
// file. It is the raw byte window behind PDF and Office previews; callers
// bound length before calling. An offset at or beyond EOF returns empty data
// with EOF set, not an error.
func (w *Workspace) ReadRange(
	ctx context.Context,
	path string,
	offset, length int64,
) (FileRange, error) {
	if offset < 0 || length <= 0 || length > math.MaxInt64-offset {
		return FileRange{}, fmt.Errorf("%w: invalid range", ErrInvalidArgument)
	}
	if err := w.check(); err != nil {
		return FileRange{}, err
	}
	if err := ctx.Err(); err != nil {
		return FileRange{}, err
	}
	rel, err := validatePath(path, false, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return FileRange{}, err
	}

	file, err := w.root().Open(rootName(rel))
	if err != nil {
		return FileRange{}, pathErr("read", rel, err)
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return FileRange{}, pathErr("read", rel, err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		_ = file.Close()
		return FileRange{}, &PathError{Op: "read", Path: rel, Err: ErrNotFile}
	}

	if offset >= info.Size() {
		_ = file.Close()
		return FileRange{
			Path:   rel,
			Offset: offset,
			Size:   info.Size(),
			EOF:    true,
			ETag:   etagForInfo(w.root(), rel, info, w.opts().MaxReadBytes, w.etags()),
		}, nil
	}

	data, readErr := io.ReadAll(io.NewSectionReader(file, offset, length))
	after, statErr := file.Stat()
	_ = file.Close()
	if readErr != nil {
		return FileRange{}, pathErr("read", rel, readErr)
	}
	if statErr == nil {
		info = after
	}
	size := info.Size()
	return FileRange{
		Path:   rel,
		Offset: offset,
		Data:   data,
		Size:   size,
		EOF:    offset+int64(len(data)) >= size,
		ETag:   etagForInfo(w.root(), rel, info, w.opts().MaxReadBytes, w.etags()),
	}, nil
}
