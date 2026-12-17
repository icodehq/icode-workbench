package fsx

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// resolvedRoot is one watch root after containment and existence checks.
type resolvedRoot struct {
	rel string
	abs string
}

// Subscription is one caller's visible-root watch.
type Subscription struct {
	ws           *Workspace
	manager      *watchManager
	debounce     time.Duration
	maxPaths     int
	pollInterval time.Duration
	auto         bool

	opMu sync.Mutex // root updates, mode switches, close

	mu        sync.Mutex
	closed    bool
	mode      WatchMode
	broker    watchBroker
	roots     map[string]string // rel -> canonical absolute
	pending   map[string]struct{}
	rescan    bool
	err       error
	fallbacks int

	wake   chan struct{}
	events chan ChangeBatch
	stop   chan struct{}
	done   chan struct{}
}

// Watch starts a subscription for the given visible roots.
func (w *Workspace) Watch(opts WatchOptions) (*Subscription, error) {
	if err := w.check(); err != nil {
		return nil, err
	}
	mode := opts.Mode
	if mode == WatchAuto {
		mode = w.opts().WatchMode
	}
	if mode > WatchPoll {
		return nil, &PathError{Op: "watch", Err: ErrInvalidArgument}
	}
	if opts.Debounce < 0 || opts.MaxPaths < 0 || opts.PollInterval < 0 {
		return nil, &PathError{Op: "watch", Err: ErrInvalidArgument}
	}
	debounce := opts.Debounce
	if debounce == 0 {
		debounce = w.opts().Debounce
	}
	if debounce < minDebounce {
		debounce = minDebounce
	}
	if debounce > maxDebounce {
		debounce = maxDebounce
	}
	maxPaths := opts.MaxPaths
	if maxPaths == 0 {
		maxPaths = w.opts().MaxBatchPaths
	}
	pollInterval := opts.PollInterval
	if pollInterval == 0 {
		pollInterval = w.opts().PollInterval
	}
	if pollInterval < minPollInterval {
		pollInterval = minPollInterval
	}
	if pollInterval > maxPollInterval {
		pollInterval = maxPollInterval
	}

	roots := opts.Roots
	if len(roots) == 0 {
		roots = []string{""}
	}
	resolved, _, err := w.resolveWatchRoots(roots)
	if err != nil {
		return nil, err
	}
	finalMode, err := w.chooseWatchMode(mode, resolved)
	if err != nil {
		return nil, err
	}
	for _, root := range resolved {
		w.ignore().prefetch(root.rel)
	}

	sub := &Subscription{
		ws:           w,
		manager:      w.watchManager(),
		debounce:     debounce,
		maxPaths:     maxPaths,
		pollInterval: pollInterval,
		auto:         mode == WatchAuto,
		mode:         finalMode,
		roots:        make(map[string]string, len(resolved)),
		pending:      make(map[string]struct{}),
		wake:         make(chan struct{}, 1),
		events:       make(chan ChangeBatch, 1),
		stop:         make(chan struct{}),
		done:         make(chan struct{}),
	}
	for _, root := range resolved {
		sub.roots[root.rel] = root.abs
	}
	// The pump starts before the subscription becomes visible to the manager.
	// CloseAll can then always wait for it, even if binding fails below.
	go sub.run()

	broker, err := sub.manager.brokerFor(finalMode)
	if err == nil {
		sub.mu.Lock()
		sub.broker = broker
		sub.mu.Unlock()
		err = bindRoots(broker, sub, resolved)
	}
	if err != nil && sub.auto && finalMode == WatchNative {
		poll, pollErr := sub.manager.brokerFor(WatchPoll)
		if pollErr == nil {
			sub.mu.Lock()
			sub.mode = WatchPoll
			sub.broker = poll
			sub.mu.Unlock()
			broker = poll
			err = bindRoots(poll, sub, resolved)
		} else {
			err = pollErr
		}
	}
	if err != nil {
		_ = sub.Close()
		return nil, err
	}
	if err := sub.manager.register(sub); err != nil {
		_ = sub.Close()
		return nil, err
	}
	sub.requestRescan()
	sub.mu.Lock()
	closed := sub.closed
	sub.mu.Unlock()
	if closed {
		return nil, ErrSubscriptionClosed
	}
	return sub, nil
}

func bindRoots(broker watchBroker, sub *Subscription, roots []resolvedRoot) error {
	for _, root := range roots {
		if err := broker.add(sub, root.abs, root.rel); err != nil {
			for _, previous := range roots {
				if previous.abs == root.abs {
					break
				}
				broker.remove(sub, previous.abs)
			}
			return err
		}
	}
	return nil
}

func (m *watchManager) brokerFor(mode WatchMode) (watchBroker, error) {
	switch mode {
	case WatchPoll:
		return m.pollBroker()
	case WatchNative:
		return m.nativeBroker()
	default:
		return nil, &PathError{Op: "watch", Err: ErrInvalidArgument}
	}
}

func (w *Workspace) chooseWatchMode(requested WatchMode, roots []resolvedRoot) (WatchMode, error) {
	switch requested {
	case WatchPoll:
		return WatchPoll, nil
	case WatchNative:
		if w.opts().Platform != "darwin" {
			for _, root := range roots {
				if !autoNativeOK(root.abs, w.opts().Platform) {
					return 0, &PathError{Op: "watch", Err: ErrWatchUnsupported}
				}
			}
		}
		return WatchNative, nil
	default:
		if w.opts().Platform == "darwin" {
			return WatchPoll, nil
		}
		for _, root := range roots {
			if !autoNativeOK(root.abs, w.opts().Platform) {
				return WatchPoll, nil
			}
		}
		return WatchNative, nil
	}
}

// resolveWatchRoots validates, contains, and stats the requested roots.
func (w *Workspace) resolveWatchRoots(roots []string) ([]resolvedRoot, RootUpdate, error) {
	var report RootUpdate
	seen := make(map[string]struct{}, len(roots))
	seenAbs := make(map[string]struct{}, len(roots))
	resolved := make([]resolvedRoot, 0, len(roots))
	for _, rel := range roots {
		validated, err := validatePath(rel, true, w.opts().Platform, w.opts().MaxPathBytes)
		if err != nil {
			return nil, report, err
		}
		if _, ok := seen[validated]; ok {
			continue
		}
		seen[validated] = struct{}{}
		if validated != "" && w.ignore().watchSkip(validated) {
			report.Dropped = append(report.Dropped, validated)
			continue
		}
		absolute := filepath.Join(w.Root(), filepath.FromSlash(validated))
		canonical, err := canonicalPath(absolute)
		if err != nil {
			report.Missing = append(report.Missing, validated)
			continue
		}
		relative, err := filepath.Rel(w.Root(), canonical)
		if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			report.Missing = append(report.Missing, validated)
			continue
		}
		info, err := os.Stat(canonical)
		if err != nil || !info.IsDir() {
			report.Missing = append(report.Missing, validated)
			continue
		}
		if _, duplicate := seenAbs[canonical]; duplicate {
			continue
		}
		seenAbs[canonical] = struct{}{}
		resolved = append(resolved, resolvedRoot{rel: validated, abs: canonical})
	}
	if len(resolved) > w.opts().MaxWatchRoots {
		return nil, report, &PathError{Op: "watch", Err: ErrInvalidArgument}
	}
	report.Bound = len(resolved)
	return resolved, report, nil
}

// UpdateRoots replaces the subscription's visible roots and forces a rescan.
func (s *Subscription) UpdateRoots(roots []string) (RootUpdate, error) {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return RootUpdate{}, ErrSubscriptionClosed
	}
	s.mu.Unlock()
	if len(roots) == 0 {
		roots = []string{""}
	}
	resolved, report, err := s.ws.resolveWatchRoots(roots)
	if err != nil {
		return report, err
	}

	s.mu.Lock()
	oldRoots := make(map[string]string, len(s.roots))
	for rel, abs := range s.roots {
		oldRoots[rel] = abs
	}
	mode := s.mode
	broker := s.broker
	s.mu.Unlock()

	newByAbs := make(map[string]string, len(resolved))
	for _, root := range resolved {
		newByAbs[root.abs] = root.rel
	}
	for rel, abs := range oldRoots {
		if _, keep := newByAbs[abs]; !keep {
			broker.remove(s, abs)
			delete(oldRoots, rel)
		}
	}
	added := make([]resolvedRoot, 0, len(resolved))
	for _, root := range resolved {
		if oldAbs, exists := oldRoots[root.rel]; exists && oldAbs == root.abs {
			continue
		}
		if err := broker.add(s, root.abs, root.rel); err != nil {
			for _, previous := range added {
				broker.remove(s, previous.abs)
			}
			if s.auto && mode == WatchNative {
				if switchErr := s.switchToPollLocked(err); switchErr != nil {
					return report, switchErr
				}
				// Rebind the full new set on the poll broker. Adding an old
				// root again is idempotent per subscription.
				s.mu.Lock()
				pollBroker := s.broker
				s.mu.Unlock()
				added = nil
				for _, candidate := range resolved {
					if addErr := pollBroker.add(s, candidate.abs, candidate.rel); addErr != nil {
						for _, previous := range added {
							pollBroker.remove(s, previous.abs)
						}
						return report, addErr
					}
					added = append(added, candidate)
				}
			} else {
				return report, err
			}
		} else {
			added = append(added, root)
		}
	}
	s.mu.Lock()
	s.roots = make(map[string]string, len(resolved))
	for _, root := range resolved {
		s.roots[root.rel] = root.abs
	}
	s.mu.Unlock()
	s.requestRescan()
	return report, nil
}

// switchToPollLocked moves every root to the poll broker. opMu must be held.
func (s *Subscription) switchToPollLocked(cause error) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrSubscriptionClosed
	}
	if s.mode == WatchPoll {
		s.mu.Unlock()
		return nil
	}
	roots := make(map[string]string, len(s.roots))
	for rel, abs := range s.roots {
		roots[rel] = abs
	}
	native, _ := s.broker.(*nativeBroker)
	s.mu.Unlock()

	poll, err := s.manager.pollBroker()
	if err != nil {
		return err
	}
	for _, abs := range roots {
		if native != nil {
			native.remove(s, abs)
		}
	}
	added := make([]string, 0, len(roots))
	for rel, abs := range roots {
		if err := poll.add(s, abs, rel); err != nil {
			for _, previous := range added {
				poll.remove(s, previous)
			}
			return err
		}
		added = append(added, abs)
	}
	s.mu.Lock()
	s.mode = WatchPoll
	s.broker = poll
	s.fallbacks++
	s.mu.Unlock()
	s.requestRescan()
	_ = cause
	return nil
}

// nativeFailed is called by the native broker on an unrecoverable error.
func (s *Subscription) nativeFailed(err error) {
	s.opMu.Lock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		s.opMu.Unlock()
		return
	}
	auto := s.auto
	s.mu.Unlock()
	if auto {
		if switchErr := s.switchToPollLocked(err); switchErr == nil {
			s.opMu.Unlock()
			return
		} else {
			err = switchErr
		}
	}
	stop := s.closeLocked(err)
	s.opMu.Unlock()
	if stop {
		close(s.stop)
		<-s.done
	}
}

// Close stops the subscription and closes Events.
func (s *Subscription) Close() error {
	s.opMu.Lock()
	stop := s.closeLocked(nil)
	s.opMu.Unlock()
	if stop {
		close(s.stop)
		<-s.done
	}
	return nil
}

// closeLocked marks the subscription closed and releases roots. opMu is held.
func (s *Subscription) closeLocked(err error) bool {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return false
	}
	s.closed = true
	if err != nil {
		s.err = err
	}
	roots := make(map[string]string, len(s.roots))
	for rel, abs := range s.roots {
		roots[rel] = abs
	}
	broker := s.broker
	s.mu.Unlock()

	s.manager.unregister(s)
	if broker != nil {
		for _, abs := range roots {
			broker.remove(s, abs)
		}
	}
	return true
}

// Events returns the subscription's batches. It closes on Close or fatal
// watch failure.
func (s *Subscription) Events() <-chan ChangeBatch { return s.events }

func (s *Subscription) Mode() WatchMode {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.mode
}

func (s *Subscription) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

func (s *Subscription) Stats() WatchStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	stats := WatchStats{
		Mode:      s.mode,
		Roots:     len(s.roots),
		Pending:   len(s.pending),
		Fallbacks: s.fallbacks,
	}
	if s.mode == WatchNative {
		stats.NativeWatches = len(s.roots)
	}
	if s.mode == WatchPoll {
		stats.PollRoots = len(s.roots)
	}
	return stats
}

// coversExplicitRoot reports whether path is inside a non-root directory the
// caller explicitly expanded. Ignored files stay hidden under the worktree
// root, but opening an ignored folder (Show Git Ignored Files) must keep that
// folder live.
func (s *Subscription) coversExplicitRoot(path string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for rel := range s.roots {
		if rel != "" && (path == rel || strings.HasPrefix(path, rel+"/")) {
			return true
		}
	}
	return false
}

func (s *Subscription) requestRescan() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.rescan = true
	s.pending = make(map[string]struct{})
	s.mu.Unlock()
	s.signal()
}

// enqueue is called by brokers; it never blocks.
func (s *Subscription) enqueue(rel string) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	if s.rescan {
		s.mu.Unlock()
		return
	}
	if len(s.pending) >= s.maxPaths {
		s.rescan = true
		s.pending = make(map[string]struct{})
		s.mu.Unlock()
		s.signal()
		return
	}
	s.pending[rel] = struct{}{}
	s.mu.Unlock()
	s.signal()
}

func (s *Subscription) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Subscription) run() {
	defer close(s.done)
	defer close(s.events)
	for {
		select {
		case <-s.stop:
			return
		case <-s.wake:
		}
		timer := time.NewTimer(s.debounce)
		select {
		case <-s.stop:
			timer.Stop()
			return
		case <-timer.C:
		}
		batch, ok := s.flush()
		if !ok {
			return
		}
		if batch == nil {
			continue
		}
		select {
		case s.events <- *batch:
		case <-s.stop:
			return
		}
	}
}

func (s *Subscription) flush() (*ChangeBatch, bool) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, false
	}
	if s.rescan {
		s.rescan = false
		s.pending = make(map[string]struct{})
		s.mu.Unlock()
		s.ws.clearListingCache()
		return &ChangeBatch{Rescan: true}, true
	}
	if len(s.pending) == 0 {
		s.mu.Unlock()
		return nil, true
	}
	pending := make([]string, 0, len(s.pending))
	for path := range s.pending {
		pending = append(pending, path)
	}
	s.pending = make(map[string]struct{})
	s.mu.Unlock()

	ignoreChanged := false
	for _, path := range pending {
		s.ws.etags().invalidate(path)
		s.ws.invalidateListingForPath(path)
		if baseRel(path) == ".gitignore" {
			s.ws.ignore().invalidate(path)
			ignoreChanged = true
		}
	}
	if ignoreChanged {
		s.requestRescan()
		return nil, true
	}

	paths := make([]string, 0, len(pending))
	for _, path := range pending {
		isDir := s.ws.pathIsDir(path)
		if s.ws.watchIgnored(path, isDir) && !s.coversExplicitRoot(path) {
			continue
		}
		paths = append(paths, path)
	}
	if len(paths) == 0 {
		return nil, true
	}
	if len(paths) > s.maxPaths {
		return &ChangeBatch{Rescan: true}, true
	}
	sort.Strings(paths)
	return &ChangeBatch{Paths: paths}, true
}
