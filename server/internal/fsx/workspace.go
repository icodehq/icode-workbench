package fsx

import (
	"errors"
	"os"
	"sync"
)

// Workspace is one handle on a canonical workspace root. Handles are cheap;
// the root, ignore matcher, and ETag cache are shared.
type Workspace struct {
	engine *Engine
	shared *sharedWorkspace

	mu     sync.Mutex
	closed bool
	subs   map[*Subscription]struct{}
}

// Root returns the canonical absolute root path.
func (w *Workspace) Root() string { return w.shared.path }

// Close closes the handle's subscriptions and releases the shared root. It is
// idempotent.
func (w *Workspace) Close() error {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return nil
	}
	w.closed = true
	subs := make([]*Subscription, 0, len(w.subs))
	for sub := range w.subs {
		subs = append(subs, sub)
	}
	w.subs = make(map[*Subscription]struct{})
	w.mu.Unlock()

	var errs []error
	for _, sub := range subs {
		if err := sub.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	w.engine.release(w.shared)
	return errors.Join(errs...)
}

// Invalidate drops cached ETags for paths changed outside fsx (trash, restore,
// external tools). The next read or stat recomputes them.
func (w *Workspace) Invalidate(paths ...string) {
	for _, path := range paths {
		w.etags().invalidate(path)
		w.invalidateListingForPath(path)
	}
}

func (w *Workspace) check() error {
	w.mu.Lock()
	closed := w.closed
	w.mu.Unlock()
	if closed || w.shared.isClosed() {
		return ErrWorkspaceClosed
	}
	return nil
}

func (w *Workspace) registerSub(sub *Subscription) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return ErrWorkspaceClosed
	}
	if w.shared.isClosed() {
		return ErrWorkspaceClosed
	}
	w.subs[sub] = struct{}{}
	return nil
}

func (w *Workspace) unregisterSub(sub *Subscription) {
	w.mu.Lock()
	delete(w.subs, sub)
	w.mu.Unlock()
}

func (w *Workspace) opts() Options { return w.engine.opts }

func (w *Workspace) queue() *keyedQueue { return w.engine.queue }

func (w *Workspace) root() *os.Root { return w.shared.root }

func (w *Workspace) ignore() *ignoreMatcher { return w.shared.ignore }

func (w *Workspace) etags() *etagCache { return w.shared.etags }

func (w *Workspace) listings() *listCache { return w.shared.listings }

func (w *Workspace) watchManager() *watchManager { return w.engine.watchManager() }
