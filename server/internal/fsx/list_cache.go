package fsx

import (
	"container/list"
	"strconv"
	"sync"
	"time"
)

type listCacheKey struct {
	dir             string
	includeIgnored  bool
	includeDotfiles bool
	sort            string
	direction       string
}

const maxListChangeLog = 512

type listChange struct {
	seq  uint64
	path string
}

type listCacheEntry struct {
	key        listCacheKey
	entries    []Entry
	dirModTime int64
	revision   string
	builtAt    time.Time
	elem       *list.Element
}

// listCache memoizes filtered, sorted directory snapshots. Snapshots are
// immutable once built; callers copy the page they return. Mutations and watch
// events invalidate affected directories, and the TTL bounds external changes
// when no watcher is active.
type listCache struct {
	mu             sync.Mutex
	ttl            time.Duration
	maxEntries     int
	maxItems       int
	entries        map[listCacheKey]*listCacheEntry
	order          *list.List
	totalItems     int
	seq            uint64
	changeSeq      uint64
	resetSeq       uint64
	droppedThrough uint64
	changes        []listChange
}

func newListCache(ttl time.Duration, maxEntries int) *listCache {
	if ttl <= 0 {
		ttl = defaultListCacheTTL
	}
	if maxEntries <= 0 {
		maxEntries = defaultListCacheEntries
	}
	return &listCache{
		ttl:        ttl,
		maxEntries: maxEntries,
		maxItems:   maxListCacheItems,
		entries:    make(map[listCacheKey]*listCacheEntry),
		order:      list.New(),
	}
}

func (c *listCache) get(key listCacheKey, dirModTime int64, now time.Time) *listCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return nil
	}
	if now.Sub(entry.builtAt) >= c.ttl || entry.dirModTime != dirModTime {
		c.removeLocked(entry)
		return nil
	}
	c.order.MoveToFront(entry.elem)
	return entry
}

func (c *listCache) put(
	key listCacheKey,
	entries []Entry,
	dirModTime int64,
	now time.Time,
) *listCacheEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if existing, ok := c.entries[key]; ok {
		c.removeLocked(existing)
	}
	c.seq++
	entry := &listCacheEntry{
		key:        key,
		entries:    entries,
		dirModTime: dirModTime,
		revision:   strconv.FormatInt(now.UnixNano(), 36) + "-" + strconv.FormatUint(c.seq, 10),
		builtAt:    now,
	}
	entry.elem = c.order.PushFront(entry)
	c.entries[key] = entry
	c.totalItems += len(entries)
	for c.order.Len() > c.maxEntries ||
		(c.totalItems > c.maxItems && c.order.Len() > 1) {
		oldest := c.order.Back()
		if oldest == nil {
			break
		}
		value, ok := oldest.Value.(*listCacheEntry)
		if !ok {
			c.order.Remove(oldest)
			continue
		}
		c.removeLocked(value)
	}
	return entry
}

func (c *listCache) clear() {
	c.mu.Lock()
	c.entries = make(map[listCacheKey]*listCacheEntry)
	c.order = list.New()
	c.totalItems = 0
	c.changeSeq++
	c.resetSeq = c.changeSeq
	c.droppedThrough = c.changeSeq
	c.changes = c.changes[:0]
	c.mu.Unlock()
}

func (c *listCache) recordChangeLocked(path string) {
	c.changeSeq++
	if len(c.changes) >= maxListChangeLog {
		dropped := c.changes[0]
		if dropped.seq > c.droppedThrough {
			c.droppedThrough = dropped.seq
		}
		copy(c.changes, c.changes[1:])
		c.changes = c.changes[:len(c.changes)-1]
	}
	c.changes = append(c.changes, listChange{seq: c.changeSeq, path: path})
}

func (c *listCache) cursor() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.changeSeq
}

// changesSince reports invalidation paths after cursor. reset is true when the
// caller cannot catch up from its cursor (a clear, log overflow, or a future
// cursor) and must rebuild.
func (c *listCache) changesSince(cursor uint64) (paths []string, reset bool, current uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	current = c.changeSeq
	if cursor > current || cursor < c.resetSeq || cursor < c.droppedThrough {
		return nil, true, current
	}
	for _, change := range c.changes {
		if change.seq > cursor {
			paths = append(paths, change.path)
		}
	}
	return paths, false, current
}

// invalidatePath drops cached listings for the affected directory, anything
// below it, and (for modified-time sorts) ancestor listings whose child
// metadata may have changed.
func (c *listCache) invalidatePath(path string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.recordChangeLocked(path)
	parent := parentRel(path)
	for _, entry := range c.entries {
		dir := entry.key.dir
		if dir == parent || dir == path || isUnder(path, dir) ||
			(entry.key.sort == "modified" && isUnder(dir, path)) ||
			(path == "" && dir == "") {
			c.removeLocked(entry)
		}
	}
}

func (c *listCache) removeLocked(entry *listCacheEntry) {
	if current, ok := c.entries[entry.key]; !ok || current != entry {
		return
	}
	delete(c.entries, entry.key)
	if entry.elem != nil {
		c.order.Remove(entry.elem)
		entry.elem = nil
	}
	c.totalItems -= len(entry.entries)
	if c.totalItems < 0 {
		c.totalItems = 0
	}
}

// invalidateListingForPath is a small convenience used by mutation paths.
// A changed .gitignore affects every cached listing below it, so drop the whole
// cache and refresh the matcher immediately rather than waiting for the watcher.
func (w *Workspace) invalidateListingForPath(path string) {
	if baseRel(path) == ".gitignore" {
		w.ignore().invalidate(path)
		w.clearListingCache()
		return
	}
	if w.shared.listings != nil {
		w.shared.listings.invalidatePath(path)
	}
}

func (w *Workspace) clearListingCache() {
	if w.shared.listings != nil {
		w.shared.listings.clear()
	}
}

// ClearListCache drops cached directory snapshots so the next list reads from
// disk. Used by explicit refresh requests.
func (w *Workspace) ClearListCache() {
	w.clearListingCache()
}

// RefreshIgnoreSources drops cached .gitignore chains so a full revalidation
// observes external ignore-file edits without a watcher.
func (w *Workspace) RefreshIgnoreSources() {
	w.ignore().resetSources()
}

// ListCacheCursor returns the current directory-cache change sequence.
func (w *Workspace) ListCacheCursor() uint64 {
	if w.shared.listings == nil {
		return 0
	}
	return w.shared.listings.cursor()
}

// ListCacheChangesSince returns invalidated paths after cursor. reset means the
// caller must rebuild from scratch. current is the sequence after this read.
func (w *Workspace) ListCacheChangesSince(cursor uint64) (paths []string, reset bool, current uint64) {
	if w.shared.listings == nil {
		return nil, true, 0
	}
	return w.shared.listings.changesSince(cursor)
}

func (w *Workspace) listingCacheEnabled() bool {
	return w.shared.listings != nil
}
