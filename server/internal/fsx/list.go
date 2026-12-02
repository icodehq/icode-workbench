package fsx

import (
	"context"
	"os"
	"sort"
	"strings"
)

// List reads one directory. Symlinks and irregular entries are skipped, `.git`
// is hidden, entries are sorted by name, then capped at MaxListEntries.
func (w *Workspace) List(ctx context.Context, dir string) (Listing, error) {
	if err := w.check(); err != nil {
		return Listing{}, err
	}
	if err := ctx.Err(); err != nil {
		return Listing{}, err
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

	listing := Listing{Path: validated, Entries: make([]Entry, 0, len(entries))}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return Listing{}, err
		}
		if entry.Name() == ".git" || entry.Type()&os.ModeSymlink != 0 {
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
		item := Entry{
			Name: entry.Name(),
			Path: joinRel(validated, entry.Name()),
			Kind: KindDirectory,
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
		listing.Entries = append(listing.Entries, item)
	}

	sort.Slice(listing.Entries, func(i, j int) bool {
		return listing.Entries[i].Name < listing.Entries[j].Name
	})
	if len(listing.Entries) > w.opts().MaxListEntries {
		listing.Entries = listing.Entries[:w.opts().MaxListEntries]
		listing.Truncated = true
	}
	return listing, nil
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
