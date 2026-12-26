package host

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	groupSnapshotMaxDepth = 8
	groupSnapshotMaxFiles = 4000
	groupSnapshotKeep     = 128
)

type groupFileStamp struct {
	size    int64
	modTime int64
}

type groupTurnSnapshot struct {
	root  string
	files map[string]groupFileStamp
}

// groupSnapshotStore keeps bounded per-turn workspace snapshots taken at
// group wake time so the API can diff written files after the turn ends.
type groupSnapshotStore struct {
	mu    sync.Mutex
	items map[string]groupTurnSnapshot
	order []string
}

func (s *groupSnapshotStore) put(key string, snapshot groupTurnSnapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items == nil {
		s.items = make(map[string]groupTurnSnapshot)
	}
	if _, exists := s.items[key]; !exists {
		s.order = append(s.order, key)
	}
	s.items[key] = snapshot
	for len(s.order) > groupSnapshotKeep {
		oldest := s.order[0]
		s.order = s.order[1:]
		delete(s.items, oldest)
	}
}

func (s *groupSnapshotStore) get(key string) (groupTurnSnapshot, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	snapshot, ok := s.items[key]
	return snapshot, ok
}

func groupSnapshotKey(sessionID, turnID string) string {
	return sessionID + "\x00" + turnID
}

func ignoredGroupSnapshotName(name string) bool {
	switch name {
	case ".git", "node_modules", ".hg", ".svn", ".DS_Store", "__pycache__":
		return true
	default:
		return false
	}
}

func walkGroupWorkspace(root string) map[string]groupFileStamp {
	files := make(map[string]groupFileStamp)
	cleanRoot := filepath.Clean(root)
	if cleanRoot == "" || cleanRoot == "." {
		return files
	}
	info, err := os.Lstat(cleanRoot)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return files
	}
	count := 0
	_ = filepath.WalkDir(cleanRoot, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if entry != nil && entry.IsDir() && path != cleanRoot {
				return fs.SkipDir
			}
			return nil
		}
		if path == cleanRoot {
			return nil
		}
		name := entry.Name()
		if entry.IsDir() {
			if ignoredGroupSnapshotName(name) {
				return fs.SkipDir
			}
			rel, err := filepath.Rel(cleanRoot, path)
			if err != nil {
				return fs.SkipDir
			}
			depth := strings.Count(filepath.ToSlash(rel), "/") + 1
			if depth >= groupSnapshotMaxDepth {
				return fs.SkipDir
			}
			return nil
		}
		if ignoredGroupSnapshotName(name) {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(cleanRoot, path)
		if err != nil {
			return nil
		}
		fileInfo, err := entry.Info()
		if err != nil {
			return nil
		}
		count++
		if count > groupSnapshotMaxFiles {
			return fs.SkipAll
		}
		files[filepath.ToSlash(rel)] = groupFileStamp{
			size:    fileInfo.Size(),
			modTime: fileInfo.ModTime().UnixNano(),
		}
		return nil
	})
	return files
}

func takeGroupTurnSnapshot(root string) groupTurnSnapshot {
	return groupTurnSnapshot{root: filepath.Clean(root), files: walkGroupWorkspace(root)}
}

func diffGroupTurnFiles(snapshot groupTurnSnapshot) []protocol.GroupTurnFile {
	if snapshot.root == "" || snapshot.files == nil {
		return nil
	}
	current := walkGroupWorkspace(snapshot.root)
	paths := make([]string, 0)
	changes := make(map[string]string)
	for path, stamp := range current {
		previous, existed := snapshot.files[path]
		if !existed {
			changes[path] = "created"
			paths = append(paths, path)
			continue
		}
		if previous.size != stamp.size || previous.modTime != stamp.modTime {
			changes[path] = "modified"
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	if len(paths) > 1000 {
		paths = paths[:1000]
	}
	out := make([]protocol.GroupTurnFile, 0, len(paths))
	for _, path := range paths {
		out = append(out, protocol.GroupTurnFile{Path: path, Change: changes[path]})
	}
	return out
}

func snapshotTime(now time.Time) int64 { return now.UTC().UnixNano() }
