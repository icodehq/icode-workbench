package fsx

import (
	"os"
	"sync"
	"time"
)

type pollEntry struct {
	isDir bool
	size  int64
	mtime int64
}

type pollRoot struct {
	path     string
	uses     map[*Subscription]string
	refs     int
	snapshot map[string]pollEntry
	info     os.FileInfo
	next     time.Time
	interval time.Duration
	failures int
}

type pollBroker struct {
	opts Options

	mu     sync.Mutex
	roots  map[string]*pollRoot
	closed bool

	stop chan struct{}
	done chan struct{}
}

func newPollBroker(opts Options) *pollBroker {
	broker := &pollBroker{
		opts:  opts,
		roots: make(map[string]*pollRoot),
		stop:  make(chan struct{}),
		done:  make(chan struct{}),
	}
	go broker.loop()
	return broker
}

func (b *pollBroker) add(sub *Subscription, abs, rel string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return ErrEngineClosed
	}
	interval := sub.pollInterval
	if interval <= 0 {
		interval = b.opts.PollInterval
	}
	if root, ok := b.roots[abs]; ok {
		if _, exists := root.uses[sub]; exists {
			root.uses[sub] = rel
			if interval < root.interval {
				root.interval = interval
			}
			return nil
		}
		root.uses[sub] = rel
		root.refs++
		if interval < root.interval {
			root.interval = interval
		}
		return nil
	}
	snapshot, info, err := readPollSnapshot(abs)
	if err != nil {
		return pathErr("watch", rel, err)
	}
	b.roots[abs] = &pollRoot{
		path:     abs,
		uses:     map[*Subscription]string{sub: rel},
		refs:     1,
		snapshot: snapshot,
		info:     info,
		next:     time.Now(),
		interval: interval,
	}
	return nil
}

func (b *pollBroker) remove(sub *Subscription, abs string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	root, ok := b.roots[abs]
	if !ok {
		return
	}
	if _, exists := root.uses[sub]; !exists {
		return
	}
	delete(root.uses, sub)
	root.refs--
	if root.refs <= 0 {
		delete(b.roots, abs)
	}
}

func (b *pollBroker) close() error {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil
	}
	b.closed = true
	b.roots = make(map[string]*pollRoot)
	b.mu.Unlock()
	close(b.stop)
	<-b.done
	return nil
}

func (b *pollBroker) loop() {
	defer close(b.done)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-b.stop:
			return
		case now := <-ticker.C:
			b.tick(now)
		}
	}
}

func (b *pollBroker) tick(now time.Time) {
	b.mu.Lock()
	roots := make([]*pollRoot, 0, len(b.roots))
	for _, root := range b.roots {
		if !root.next.After(now) {
			roots = append(roots, root)
		}
	}
	b.mu.Unlock()

	budget := b.opts.PollBudgetEntries
	for i, root := range roots {
		if budget <= 0 {
			b.mu.Lock()
			for _, deferred := range roots[i:] {
				deferred.next = now.Add(deferred.interval)
			}
			b.mu.Unlock()
			break
		}
		_, scanned, err := b.scan(root)
		if err != nil {
			continue
		}
		budget -= scanned
	}
}

func (b *pollBroker) scan(root *pollRoot) ([]string, int, error) {
	b.mu.Lock()
	path := root.path
	uses := make(map[*Subscription]string, len(root.uses))
	for sub, rel := range root.uses {
		uses[sub] = rel
	}
	previous := root.snapshot
	info := root.info
	interval := root.interval
	b.mu.Unlock()

	nextSnapshot, nextInfo, err := readPollSnapshot(path)
	if err != nil {
		for sub := range uses {
			sub.requestRescan()
		}
		b.mu.Lock()
		root.next = time.Now().Add(interval)
		root.failures++
		if root.failures >= 3 {
			root.interval = minDuration(interval*2, maxPollInterval)
			root.failures = 0
		}
		b.mu.Unlock()
		return nil, 0, err
	}
	if info == nil || !os.SameFile(info, nextInfo) {
		for sub := range uses {
			sub.requestRescan()
		}
	}

	scanned := len(nextSnapshot)
	if scanned > b.opts.PollMaxEntriesPerRoot {
		for sub := range uses {
			sub.requestRescan()
		}
		b.mu.Lock()
		root.snapshot = nextSnapshot
		root.info = nextInfo
		root.next = time.Now().Add(interval)
		b.mu.Unlock()
		return nil, scanned, nil
	}

	var changed []string
	for name, entry := range nextSnapshot {
		old, ok := previous[name]
		if !ok || old != entry {
			changed = append(changed, name)
		}
	}
	for name := range previous {
		if _, ok := nextSnapshot[name]; !ok {
			changed = append(changed, name)
		}
	}

	start := time.Now()
	for _, name := range changed {
		for sub, relRoot := range uses {
			rel := relRoot
			if name != "" {
				rel = joinRel(relRoot, name)
			}
			if sub.ws.ignore().watchSkip(rel) {
				continue
			}
			sub.enqueue(rel)
		}
	}

	b.mu.Lock()
	root.snapshot = nextSnapshot
	root.info = nextInfo
	root.next = time.Now().Add(interval)
	if time.Since(start) > interval {
		root.interval = minDuration(interval*2, maxPollInterval)
	}
	b.mu.Unlock()
	return changed, scanned, nil
}

func readPollSnapshot(path string) (map[string]pollEntry, os.FileInfo, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, nil, err
	}
	if !info.IsDir() {
		return nil, info, os.ErrInvalid
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, info, err
	}
	snapshot := make(map[string]pollEntry, len(entries))
	for _, entry := range entries {
		item := pollEntry{isDir: entry.IsDir()}
		if detail, err := entry.Info(); err == nil {
			item.isDir = detail.IsDir()
			item.size = detail.Size()
			item.mtime = detail.ModTime().UnixNano()
		}
		snapshot[entry.Name()] = item
	}
	return snapshot, info, nil
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}
