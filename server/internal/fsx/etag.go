package fsx

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"strconv"
	"sync"
)

// etagCache memoizes content hashes keyed by path+size+mtime. It is a
// best-effort optimization: a writer that preserves both size and mtime can
// still make the entry stale. Writes, removes, renames, and watch events
// invalidate entries.
type etagCache struct {
	mu      sync.Mutex
	entries map[string]etagEntry
	keys    []string
	max     int
}

type etagEntry struct {
	size     int64
	modified int64
	etag     string
}

func newETagCache(max int) *etagCache {
	if max < 0 {
		max = 0
	}
	return &etagCache{entries: make(map[string]etagEntry), max: max}
}

func (c *etagCache) get(rel string, size, modified int64) (string, bool) {
	if c == nil || c.max == 0 {
		return "", false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[rel]
	if !ok || entry.size != size || entry.modified != modified {
		return "", false
	}
	return entry.etag, true
}

func (c *etagCache) put(rel string, size, modified int64, etag string) {
	if c == nil || c.max == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[rel]; !exists {
		for len(c.keys) >= c.max && len(c.keys) > 0 {
			oldest := c.keys[0]
			c.keys = c.keys[1:]
			if _, live := c.entries[oldest]; live {
				delete(c.entries, oldest)
				break
			}
		}
		c.keys = append(c.keys, rel)
	}
	c.entries[rel] = etagEntry{size: size, modified: modified, etag: etag}
}

func (c *etagCache) invalidate(rel string) {
	if c == nil || c.max == 0 {
		return
	}
	c.mu.Lock()
	delete(c.entries, rel)
	c.mu.Unlock()
}

func (c *etagCache) invalidatePrefix(prefix string) {
	if c == nil || c.max == 0 {
		return
	}
	c.mu.Lock()
	for key := range c.entries {
		if prefix == "" || key == prefix || len(key) > len(prefix) && key[:len(prefix)] == prefix && key[len(prefix)] == '/' {
			delete(c.entries, key)
		}
	}
	c.mu.Unlock()
}

func sha256ETag(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func statETag(info os.FileInfo) string {
	return "stat:" + strconv.FormatInt(info.ModTime().UnixNano(), 10) + ":" + strconv.FormatInt(info.Size(), 10)
}

// etagForInfo hashes the file when it is within the read budget, otherwise
// falls back to the stat identity. root is the workspace root; rel is slash
// relative.
// etagForInfoFresh always hashes the current content (within the read budget)
// and is used for write preconditions, where a cached size+mtime shortcut
// could miss a same-size write inside one timestamp tick.
func etagForInfoFresh(root *os.Root, rel string, info os.FileInfo, maxRead int64) string {
	if info.IsDir() || info.Size() > maxRead {
		return statETag(info)
	}
	file, err := root.Open(rootName(rel))
	if err != nil {
		return statETag(info)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxRead+1))
	if err != nil || int64(len(data)) > maxRead {
		return statETag(info)
	}
	return sha256ETag(data)
}

func etagForInfo(root *os.Root, rel string, info os.FileInfo, maxRead int64, cache *etagCache) string {
	if info.IsDir() || info.Size() > maxRead {
		return statETag(info)
	}
	size := info.Size()
	modified := info.ModTime().UnixNano()
	if cached, ok := cache.get(rel, size, modified); ok {
		return cached
	}
	file, err := root.Open(rootName(rel))
	if err != nil {
		return statETag(info)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxRead+1))
	if err != nil || int64(len(data)) > maxRead {
		return statETag(info)
	}
	etag := sha256ETag(data)
	cache.put(rel, size, modified, etag)
	return etag
}

func modifiedMillis(info os.FileInfo) *int64 {
	modified := info.ModTime()
	if modified.IsZero() {
		return nil
	}
	return int64Ptr(modified.UnixMilli())
}
