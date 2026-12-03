package protocol

import (
	"context"
	"sync/atomic"
)

type sendQueue struct {
	frames   chan []byte
	maxBytes int64
	queued   atomic.Int64
	closed   atomic.Bool
}

func newSendQueue(maxFrames int, maxBytes int64) *sendQueue {
	if maxFrames <= 0 {
		maxFrames = 256
	}
	if maxBytes <= 0 {
		maxBytes = MaxFrameBytes
	}
	return &sendQueue{frames: make(chan []byte, maxFrames), maxBytes: maxBytes}
}

func (q *sendQueue) enqueue(ctx context.Context, data []byte, done <-chan struct{}) error {
	if q.closed.Load() {
		return ErrClosed
	}
	size := int64(len(data))
	if size > q.maxBytes {
		return ErrBackpressure
	}
	if q.queued.Add(size) > q.maxBytes {
		q.queued.Add(-size)
		return ErrBackpressure
	}
	select {
	case q.frames <- data:
		return nil
	case <-ctx.Done():
		q.queued.Add(-size)
		return ctx.Err()
	case <-done:
		q.queued.Add(-size)
		return ErrClosed
	}
}

func (q *sendQueue) dequeue(done <-chan struct{}) ([]byte, bool) {
	select {
	case data := <-q.frames:
		q.queued.Add(-int64(len(data)))
		return data, true
	case <-done:
		return nil, false
	}
}

func (q *sendQueue) close() {
	q.closed.Store(true)
}
