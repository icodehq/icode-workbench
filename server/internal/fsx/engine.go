package fsx

import (
	"errors"
	"os"
	"sync"
)

// Engine owns the process-level options, the canonical workspace registry, the
// mutation queue, and the watch manager. It performs no I/O in New.
type Engine struct {
	opts  Options
	queue *keyedQueue

	mu         sync.Mutex
	closed     bool
	workspaces map[string]*sharedWorkspace

	watchOnce sync.Once
	watch     *watchManager
	uploads   *uploadManager
}

// sharedWorkspace is the refcounted state behind one canonical root.
type sharedWorkspace struct {
	root     *os.Root
	path     string
	key      string
	info     os.FileInfo
	ignore   *ignoreMatcher
	etags    *etagCache
	listings *listCache

	mu        sync.Mutex
	refs      int
	closed    bool
	closeOnce sync.Once
}

// New validates opts and returns an Engine.
func New(opts Options) (*Engine, error) {
	normalized, err := normalizeOptions(opts)
	if err != nil {
		return nil, err
	}
	return &Engine{
		opts:       normalized,
		queue:      newKeyedQueue(),
		workspaces: make(map[string]*sharedWorkspace),
		uploads:    newUploadManager(normalized),
	}, nil
}

// Options returns the normalized engine options.
func (e *Engine) Options() Options { return e.opts }

// Open returns a handle for root. Handles for the same canonical root share one
// *os.Root, one ignore matcher, and one ETag cache; the last Close releases
// them.
func (e *Engine) Open(root string) (*Workspace, error) {
	validated, err := validateRoot(root, e.opts.Platform)
	if err != nil {
		return nil, err
	}
	canonical, err := canonicalPath(validated)
	if err != nil {
		return nil, pathErr("open", validated, err)
	}
	info, err := os.Stat(canonical)
	if err != nil {
		return nil, pathErr("open", validated, err)
	}
	if !info.IsDir() {
		return nil, &PathError{Op: "open", Path: validated, Err: ErrNotDir}
	}
	key := canonicalKey(canonical, e.opts.Platform)

	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return nil, ErrEngineClosed
	}
	if shared := e.lookupLocked(key, info); shared != nil {
		shared.refs++
		e.mu.Unlock()
		return &Workspace{engine: e, shared: shared, subs: make(map[*Subscription]struct{})}, nil
	}
	e.mu.Unlock()

	rootHandle, err := os.OpenRoot(canonical)
	if err != nil {
		return nil, pathErr("open", validated, err)
	}

	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		_ = rootHandle.Close()
		return nil, ErrEngineClosed
	}
	if shared := e.lookupLocked(key, info); shared != nil {
		shared.refs++
		e.mu.Unlock()
		_ = rootHandle.Close()
		return &Workspace{engine: e, shared: shared, subs: make(map[*Subscription]struct{})}, nil
	}
	shared := &sharedWorkspace{
		root:     rootHandle,
		path:     canonical,
		key:      key,
		info:     info,
		ignore:   newIgnoreMatcher(rootHandle, e.opts.Ignore),
		etags:    newETagCache(e.opts.ETagCacheEntries),
		listings: newListCache(e.opts.ListCacheTTL, e.opts.ListCacheEntries),
		refs:     1,
	}
	e.workspaces[key] = shared
	e.mu.Unlock()

	return &Workspace{engine: e, shared: shared, subs: make(map[*Subscription]struct{})}, nil
}

// Close stops the watch manager and closes every shared root. Handles issued
// earlier fail with ErrWorkspaceClosed.
func (e *Engine) Close() error {
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return nil
	}
	e.closed = true
	shared := make([]*sharedWorkspace, 0, len(e.workspaces))
	for _, ws := range e.workspaces {
		shared = append(shared, ws)
	}
	e.workspaces = make(map[string]*sharedWorkspace)
	e.mu.Unlock()

	if e.uploads != nil {
		e.uploads.close()
	}
	e.watchOnce.Do(func() {
		if e.watch == nil {
			e.watch = newWatchManager(e.opts)
		}
	})
	watchErr := e.watch.CloseAll()
	var errs []error
	if watchErr != nil {
		errs = append(errs, watchErr)
	}
	for _, ws := range shared {
		if err := ws.close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// lookupLocked finds an existing workspace by canonical key or by filesystem
// identity, which dedupes case variants and bind-mount aliases on
// case-insensitive volumes. The caller holds e.mu.
func (e *Engine) lookupLocked(key string, info os.FileInfo) *sharedWorkspace {
	if shared, ok := e.workspaces[key]; ok {
		return shared
	}
	for _, shared := range e.workspaces {
		if shared.info != nil && os.SameFile(shared.info, info) {
			return shared
		}
	}
	return nil
}

func (e *Engine) watchManager() *watchManager {
	e.watchOnce.Do(func() {
		e.watch = newWatchManager(e.opts)
	})
	return e.watch
}

func (e *Engine) release(shared *sharedWorkspace) {
	e.mu.Lock()
	last := false
	if shared.refs > 0 {
		shared.refs--
		if shared.refs == 0 {
			last = true
			if e.workspaces[shared.key] == shared {
				delete(e.workspaces, shared.key)
			}
		}
	}
	e.mu.Unlock()
	if last {
		_ = shared.close()
	}
}

func (s *sharedWorkspace) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *sharedWorkspace) close() error {
	var err error
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
		err = s.root.Close()
	})
	return err
}
