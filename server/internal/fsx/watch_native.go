package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/fsnotify/fsnotify"
)

const maxMacNativeEntries = 256

var nativeRebindBackoff = []time.Duration{
	250 * time.Millisecond,
	time.Second,
	4 * time.Second,
	10 * time.Second,
	30 * time.Second,
}

type nativeBroker struct {
	opts    Options
	watcher *fsnotify.Watcher

	mu     sync.Mutex
	roots  map[string]*nativeRoot
	closed bool

	stop     chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

type nativeRoot struct {
	path           string
	uses           map[*Subscription]string
	refs           int
	info           os.FileInfo
	rebindTimer    *time.Timer
	rebindAttempts int
}

func newNativeBroker(opts Options) (*nativeBroker, error) {
	watcher, err := fsnotify.NewBufferedWatcher(uint(opts.NativeEventQueue))
	if err != nil {
		return nil, pathErr("watch", "", err)
	}
	broker := &nativeBroker{
		opts:    opts,
		watcher: watcher,
		roots:   make(map[string]*nativeRoot),
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
	}
	go broker.run()
	return broker, nil
}

func (b *nativeBroker) add(sub *Subscription, abs, rel string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return ErrEngineClosed
	}
	if root, ok := b.roots[abs]; ok {
		if _, exists := root.uses[sub]; exists {
			root.uses[sub] = rel
			return nil
		}
		root.uses[sub] = rel
		root.refs++
		return nil
	}
	if len(b.roots) >= b.opts.MaxNativeWatches {
		return &PathError{Op: "watch", Path: rel, Err: ErrWatchLimit}
	}
	info, err := os.Stat(abs)
	if err != nil {
		return pathErr("watch", rel, err)
	}
	if !info.IsDir() {
		return &PathError{Op: "watch", Path: rel, Err: ErrNotDir}
	}
	if runtime.GOOS == "darwin" {
		entries, err := os.ReadDir(abs)
		if err != nil {
			return pathErr("watch", rel, err)
		}
		if len(entries) > maxMacNativeEntries {
			return &PathError{Op: "watch", Path: rel, Err: ErrWatchLimit}
		}
	}
	if err := b.watcher.AddWith(abs, fsnotify.WithBufferSize(b.opts.NativeBufferSize)); err != nil {
		if errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EMFILE) || errors.Is(err, syscall.ENFILE) {
			return &PathError{Op: "watch", Path: rel, Err: ErrWatchLimit}
		}
		return pathErr("watch", rel, err)
	}
	b.roots[abs] = &nativeRoot{
		path: abs,
		uses: map[*Subscription]string{sub: rel},
		refs: 1,
		info: info,
	}
	return nil
}

func (b *nativeBroker) remove(sub *Subscription, abs string) {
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
	if root.refs > 0 {
		return
	}
	if root.rebindTimer != nil {
		root.rebindTimer.Stop()
	}
	delete(b.roots, abs)
	_ = b.watcher.Remove(abs)
}

func (b *nativeBroker) close() error {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		<-b.done
		return nil
	}
	b.closed = true
	for _, root := range b.roots {
		if root.rebindTimer != nil {
			root.rebindTimer.Stop()
		}
	}
	b.roots = make(map[string]*nativeRoot)
	b.mu.Unlock()
	b.shutdown()
	<-b.done
	return nil
}

func (b *nativeBroker) shutdown() {
	b.stopOnce.Do(func() {
		close(b.stop)
		_ = b.watcher.Close()
	})
}

func (b *nativeBroker) run() {
	defer close(b.done)
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-b.stop:
			return
		case event, ok := <-b.watcher.Events:
			if !ok {
				b.fail(ErrWatchUnsupported)
				return
			}
			b.dispatch(event)
		case err, ok := <-b.watcher.Errors:
			if !ok {
				b.fail(ErrWatchUnsupported)
				return
			}
			if errors.Is(err, fsnotify.ErrEventOverflow) {
				b.rescanAll()
				continue
			}
			b.fail(err)
			return
		case <-ticker.C:
			b.checkIdentities()
		}
	}
}

func (b *nativeBroker) dispatch(event fsnotify.Event) {
	ops := event.Op &^ fsnotify.Chmod
	if ops == 0 {
		return
	}
	type use struct {
		sub *Subscription
		rel string
	}
	type rootView struct {
		path string
		uses []use
	}
	var views []rootView
	var rebind []string
	b.mu.Lock()
	for path, root := range b.roots {
		uses := make([]use, 0, len(root.uses))
		for sub, rel := range root.uses {
			uses = append(uses, use{sub: sub, rel: rel})
		}
		views = append(views, rootView{path: path, uses: uses})
		if event.Name == path && ops&(fsnotify.Remove|fsnotify.Rename) != 0 {
			rebind = append(rebind, path)
		}
	}
	b.mu.Unlock()

	for _, view := range views {
		var relative string
		switch {
		case event.Name == view.path:
			relative = ""
		case strings.HasPrefix(event.Name, view.path+string(os.PathSeparator)):
			relative = filepath.ToSlash(event.Name[len(view.path)+1:])
		default:
			continue
		}
		for _, target := range view.uses {
			rel := target.rel
			if relative != "" {
				rel = joinRel(target.rel, relative)
			}
			if target.sub.ws.ignore().watchSkip(rel) {
				continue
			}
			target.sub.enqueue(rel)
		}
	}
	for _, path := range rebind {
		b.mu.Lock()
		root := b.roots[path]
		b.mu.Unlock()
		if root != nil {
			b.scheduleRebind(root)
		}
	}
}

func (b *nativeBroker) scheduleRebind(root *nativeRoot) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed || b.roots[root.path] != root || root.rebindTimer != nil {
		return
	}
	delay := nativeRebindBackoff[0]
	if root.rebindAttempts < len(nativeRebindBackoff) {
		delay = nativeRebindBackoff[root.rebindAttempts]
	}
	root.rebindAttempts++
	root.rebindTimer = time.AfterFunc(delay, func() { b.rebind(root) })
}

func (b *nativeBroker) rebind(root *nativeRoot) {
	b.mu.Lock()
	if b.closed || b.roots[root.path] != root {
		b.mu.Unlock()
		return
	}
	root.rebindTimer = nil
	_ = b.watcher.Remove(root.path)
	err := b.watcher.AddWith(root.path, fsnotify.WithBufferSize(b.opts.NativeBufferSize))
	if err == nil {
		if info, statErr := os.Stat(root.path); statErr == nil {
			root.info = info
		}
		root.rebindAttempts = 0
		uses := make([]*Subscription, 0, len(root.uses))
		for sub := range root.uses {
			uses = append(uses, sub)
		}
		b.mu.Unlock()
		for _, sub := range uses {
			sub.requestRescan()
		}
		return
	}
	if root.rebindAttempts > len(nativeRebindBackoff) {
		b.mu.Unlock()
		b.fail(err)
		return
	}
	b.mu.Unlock()
	b.scheduleRebind(root)
}

func (b *nativeBroker) checkIdentities() {
	type check struct {
		path string
		info os.FileInfo
	}
	var checks []check
	b.mu.Lock()
	for path, root := range b.roots {
		checks = append(checks, check{path: path, info: root.info})
	}
	b.mu.Unlock()
	for _, item := range checks {
		info, err := os.Stat(item.path)
		if err != nil || item.info == nil || !os.SameFile(item.info, info) {
			b.mu.Lock()
			root := b.roots[item.path]
			b.mu.Unlock()
			if root != nil {
				b.scheduleRebind(root)
			}
		}
	}
}

func (b *nativeBroker) rescanAll() {
	seen := make(map[*Subscription]struct{})
	b.mu.Lock()
	for _, root := range b.roots {
		for sub := range root.uses {
			seen[sub] = struct{}{}
		}
	}
	b.mu.Unlock()
	for sub := range seen {
		sub.requestRescan()
	}
}

func (b *nativeBroker) fail(err error) {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.closed = true
	seen := make(map[*Subscription]struct{})
	for _, root := range b.roots {
		if root.rebindTimer != nil {
			root.rebindTimer.Stop()
		}
		for sub := range root.uses {
			seen[sub] = struct{}{}
		}
	}
	b.roots = make(map[string]*nativeRoot)
	b.mu.Unlock()

	for sub := range seen {
		sub.nativeFailed(err)
	}
	b.shutdown()
}
