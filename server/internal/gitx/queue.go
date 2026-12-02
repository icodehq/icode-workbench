package gitx

import (
	"context"
	"sync"
)

// keyedQueue serializes tasks per key. Waiting is cancellable through ctx; a
// canceled waiter releases its slot so successors are never blocked.
type keyedQueue struct {
	mu    sync.Mutex
	tails map[string]chan struct{}
}

func newKeyedQueue() *keyedQueue {
	return &keyedQueue{tails: make(map[string]chan struct{})}
}

// acquire waits for the previous holder of key and returns a release function.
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

func (q *keyedQueue) finish(key string, done chan struct{}) {
	close(done)
	q.mu.Lock()
	if q.tails[key] == done {
		delete(q.tails, key)
	}
	q.mu.Unlock()
}
