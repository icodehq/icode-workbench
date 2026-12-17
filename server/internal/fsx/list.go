package fsx

import (
	"context"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"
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
// and .git are always skipped. Directory snapshots are cached and paginated by
// revision so Load more does not rescan or restat the whole directory.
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

	key := listCacheKey{
		dir:             validated,
		includeIgnored:  opts.IncludeIgnored,
		includeDotfiles: opts.IncludeDotfiles,
		sort:            opts.Sort,
		direction:       opts.Direction,
	}
	now := time.Now()
	dirModTime := info.ModTime().UnixNano()
	var entry *listCacheEntry
	if w.listings() != nil {
		entry = w.listings().get(key, dirModTime, now)
	}
	if entry == nil {
		entries, buildErr := w.readListSnapshot(ctx, validated, opts)
		if buildErr != nil {
			return Listing{}, buildErr
		}
		if w.listings() != nil {
			entry = w.listings().put(key, entries, dirModTime, now)
		} else {
			entry = &listCacheEntry{key: key, entries: entries, dirModTime: dirModTime, builtAt: now}
		}
	}
	return w.pageListing(validated, opts, entry), nil
}

func (w *Workspace) readListSnapshot(
	ctx context.Context,
	dir string,
	opts ListOptions,
) ([]Entry, error) {
	file, err := w.root().Open(rootName(dir))
	if err != nil {
		return nil, pathErr("list", dir, err)
	}
	defer file.Close()
	entries, err := file.ReadDir(-1)
	if err != nil {
		return nil, pathErr("list", dir, err)
	}
	needsMetadata := opts.Sort == "modified"
	matched := make([]Entry, 0, len(entries))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		name := entry.Name()
		if name == ".git" || entry.Type()&os.ModeSymlink != 0 ||
			strings.Contains(name, ".icode-write-") {
			continue
		}
		isDir := entry.IsDir()
		var size *int64
		var modified *int64
		if needsMetadata {
			info, infoErr := entry.Info()
			if infoErr == nil {
				isDir = info.IsDir()
				if !isDir && !info.Mode().IsRegular() {
					continue
				}
				if !isDir {
					value := info.Size()
					size = &value
				}
				modified = modifiedMillis(info)
			} else if entry.Type() != 0 && !entry.IsDir() {
				continue
			}
		} else if entry.Type() == 0 {
			// Some filesystems report DT_UNKNOWN; classify once without
			// paying for metadata on filesystems that report a type.
			if info, infoErr := entry.Info(); infoErr == nil {
				isDir = info.IsDir()
				if !isDir && !info.Mode().IsRegular() {
					continue
				}
			}
		} else if !isDir && !entry.Type().IsRegular() {
			continue
		}
		path := joinRel(dir, name)
		if !opts.IncludeDotfiles && strings.HasPrefix(name, ".") {
			continue
		}
		ignored := w.ignore().Ignored(path, isDir)
		if !opts.IncludeIgnored && ignored {
			continue
		}
		item := Entry{
			Name:             name,
			Path:             path,
			Kind:             KindDirectory,
			Size:             size,
			ModifiedAtMillis: modified,
			Ignored:          ignored,
		}
		if !isDir {
			item.Kind = KindFile
		}
		matched = append(matched, item)
	}
	descending := opts.Direction == "desc"
	sort.SliceStable(matched, func(i, j int) bool {
		return compareListEntries(matched[i], matched[j], opts.Sort, descending)
	})
	return matched, nil
}

func (w *Workspace) pageListing(dir string, opts ListOptions, entry *listCacheEntry) Listing {
	total := len(entry.entries)
	limit := opts.Limit
	if limit == 0 {
		limit = w.opts().MaxListEntries
	}
	if limit > w.opts().MaxListEntries {
		limit = w.opts().MaxListEntries
	}
	stale := opts.Revision != "" && opts.Revision != entry.revision
	offset := opts.Offset
	if stale {
		offset = 0
	}
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	page := append([]Entry(nil), entry.entries[offset:end]...)
	if opts.Sort != "modified" && !opts.OmitMetadata {
		w.fillPageMetadata(page)
	}
	return Listing{
		Path:      dir,
		Entries:   page,
		Truncated: end < total,
		Total:     total,
		Revision:  entry.revision,
		Stale:     stale,
	}
}

// fillPageMetadata stats only the entries on the returned page for name/type
// sorts. The cached snapshot itself stays metadata-free for these sorts.
func (w *Workspace) fillPageMetadata(page []Entry) {
	for i := range page {
		info, err := w.root().Lstat(rootName(page[i].Path))
		if err != nil {
			continue
		}
		isDir := info.IsDir()
		if isDir != (page[i].Kind == KindDirectory) {
			continue
		}
		if !isDir {
			if !info.Mode().IsRegular() {
				continue
			}
			size := info.Size()
			page[i].Size = &size
		} else {
			page[i].Size = nil
		}
		page[i].ModifiedAtMillis = modifiedMillis(info)
	}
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
