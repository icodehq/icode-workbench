package fsx

import (
	"context"
	"sort"
	"sync"
)

// keyedQueue serializes mutations per workspace-relative key. Waiting is
// cancellable; a canceled waiter releases its slot so successors never block.
type keyedQueue struct {
	mu    sync.Mutex
	tails map[string]chan struct{}
}

func newKeyedQueue() *keyedQueue {
	return &keyedQueue{tails: make(map[string]chan struct{})}
}

func (q *keyedQueue) acquire(ctx context.Context, key string) (func(), error) {
	q.mu.Lock()
	prev := q.tails[key]
	done := make(chan struct{})
	q.tails[key] = done
	q.mu.Unlock()

	if prev != nil {
		select {
		case <-prev:
		case <-ctx.Done():
			q.finish(key, done)
			return nil, ctx.Err()
		}
	}
	var once sync.Once
	return func() { once.Do(func() { q.finish(key, done) }) }, nil
}

// acquireMany takes several keys in sorted order, preventing the classic
// write-vs-rename deadlock. The returned release releases all of them.
func (q *keyedQueue) acquireMany(ctx context.Context, keys []string) (func(), error) {
	ordered := append([]string(nil), keys...)
	sort.Strings(ordered)
	unique := ordered[:0]
	for _, key := range ordered {
		if len(unique) == 0 || unique[len(unique)-1] != key {
			unique = append(unique, key)
		}
	}
	releases := make([]func(), 0, len(unique))
	for _, key := range unique {
		release, err := q.acquire(ctx, key)
		if err != nil {
			for i := len(releases) - 1; i >= 0; i-- {
				releases[i]()
			}
			return nil, err
		}
		releases = append(releases, release)
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			for i := len(releases) - 1; i >= 0; i-- {
				releases[i]()
			}
		})
	}, nil
}

func (q *keyedQueue) finish(key string, done chan struct{}) {
	close(done)
	q.mu.Lock()
	if q.tails[key] == done {
		delete(q.tails, key)
	}
	q.mu.Unlock()
}
