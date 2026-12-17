package fsx

import (
	"context"
	"fmt"
	"os"
	"sort"
	"strings"
)

// List reads one directory. Symlinks and irregular entries are skipped, `.git`
// is hidden, entries are sorted by name, then capped at MaxListEntries.
func (w *Workspace) List(ctx context.Context, dir string) (Listing, error) {
	return w.ListPage(ctx, dir, ListOptions{
		IncludeIgnored:  true,
		IncludeDotfiles: true,
	})
}

// ListPage reads one filtered page of a directory. Symlinks, irregular entries,
// and .git are always skipped.
func (w *Workspace) ListPage(ctx context.Context, dir string, opts ListOptions) (Listing, error) {
	if err := w.check(); err != nil {
		return Listing{}, err
	}
	if err := ctx.Err(); err != nil {
		return Listing{}, err
	}
	if opts.Offset < 0 {
		return Listing{}, fmt.Errorf("%w: list offset must not be negative", ErrInvalidArgument)
	}
	if opts.Limit < 0 {
		return Listing{}, fmt.Errorf("%w: list limit must not be negative", ErrInvalidArgument)
	}
	if opts.Sort == "" {
		opts.Sort = "name"
	}
	if opts.Sort != "name" && opts.Sort != "type" && opts.Sort != "modified" {
		return Listing{}, fmt.Errorf("%w: unknown list sort %q", ErrInvalidArgument, opts.Sort)
	}
	if opts.Direction == "" {
		opts.Direction = "asc"
	}
	if opts.Direction != "asc" && opts.Direction != "desc" {
		return Listing{}, fmt.Errorf("%w: unknown list direction %q", ErrInvalidArgument, opts.Direction)
	}
	validated, err := validatePath(dir, true, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return Listing{}, err
	}
	if hasGitSegment(validated) {
		return Listing{Path: validated}, nil
	}
	info, err := w.root().Stat(rootName(validated))
	if err != nil {
		return Listing{}, pathErr("list", validated, err)
	}
	if !info.IsDir() {
		return Listing{}, &PathError{Op: "list", Path: validated, Err: ErrNotDir}
	}

	file, err := w.root().Open(rootName(validated))
	if err != nil {
		return Listing{}, pathErr("list", validated, err)
	}
	defer file.Close()

	entries, err := file.ReadDir(-1)
	if err != nil {
		return Listing{}, pathErr("list", validated, err)
	}

	matched := make([]Entry, 0, len(entries))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return Listing{}, err
		}
		if entry.Name() == ".git" || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		if strings.Contains(entry.Name(), ".icode-write-") {
			continue
		}
		info, infoErr := entry.Info()
		isDir := entry.IsDir()
		if infoErr == nil {
			isDir = info.IsDir()
			if !isDir && !info.Mode().IsRegular() {
				continue
			}
		} else if entry.Type() != 0 && !entry.IsDir() {
			continue
		}
		path := joinRel(validated, entry.Name())
		if !opts.IncludeDotfiles && strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		ignored := w.ignore().Ignored(path, isDir)
		if !opts.IncludeIgnored && ignored {
			continue
		}
		item := Entry{
			Name:    entry.Name(),
			Path:    path,
			Kind:    KindDirectory,
			Ignored: ignored,
		}
		if !isDir {
			item.Kind = KindFile
		}
		if infoErr == nil {
			if !isDir {
				item.Size = int64Ptr(info.Size())
			}
			item.ModifiedAtMillis = modifiedMillis(info)
		}
		matched = append(matched, item)
	}

	descending := opts.Direction == "desc"
	sort.SliceStable(matched, func(i, j int) bool {
		return compareListEntries(matched[i], matched[j], opts.Sort, descending)
	})
	total := len(matched)
	limit := opts.Limit
	if limit == 0 {
		limit = w.opts().MaxListEntries
	}
	if limit > w.opts().MaxListEntries {
		limit = w.opts().MaxListEntries
	}
	offset := opts.Offset
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	page := matched[offset:end]
	return Listing{
		Path:      validated,
		Entries:   page,
		Truncated: end < total,
		Total:     total,
	}, nil
}

func hasGitSegment(rel string) bool {
	if rel == "" {
		return false
	}
	for _, segment := range strings.Split(rel, "/") {
		if segment == ".git" {
			return true
		}
	}
	return false
}
