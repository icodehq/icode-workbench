package api

import (
	"sync"
	"time"
)

type loginLimiter struct {
	mu      sync.Mutex
	now     func() time.Time
	window  time.Duration
	entries map[string][]int64
	maxKeys int
}

func newLoginLimiter(now func() time.Time) *loginLimiter {
	return &loginLimiter{
		now: now, window: 15 * time.Minute,
		entries: make(map[string][]int64), maxKeys: 4096,
	}
}

// allow reports whether key can attempt another login and, when blocked, how
// long the caller should wait.
func (l *loginLimiter) allow(key string, limit int) (time.Duration, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now().UnixMilli()
	cutoff := now - l.window.Milliseconds()
	entries := pruneTimes(l.entries[key], cutoff)
	if len(entries) == 0 {
		delete(l.entries, key)
	} else {
		l.entries[key] = entries
	}
	if len(entries) < limit {
		return 0, true
	}
	wait := time.Duration(entries[0]+l.window.Milliseconds()-now) * time.Millisecond
	if wait < time.Second {
		wait = time.Second
	}
	return wait, false
}

func (l *loginLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now().UnixMilli()
	cutoff := now - l.window.Milliseconds()
	if len(l.entries) >= l.maxKeys {
		for k, values := range l.entries {
			if len(pruneTimes(values, cutoff)) == 0 {
				delete(l.entries, k)
			}
		}
	}
	if len(l.entries) >= l.maxKeys {
		return
	}
	l.entries[key] = append(l.entries[key], now)
}

func (l *loginLimiter) reset(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

func pruneTimes(values []int64, cutoff int64) []int64 {
	index := 0
	for index < len(values) && values[index] <= cutoff {
		index++
	}
	return values[index:]
}
