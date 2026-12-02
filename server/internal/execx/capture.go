package execx

import (
	"sync"
	"unicode/utf8"
)

// stdoutCapture retains at most budget bytes of stdout. The first write that
// exceeds the budget marks the stream truncated and fires notify exactly once;
// later bytes are discarded.
type stdoutCapture struct {
	mu        sync.Mutex
	buf       []byte
	budget    int64
	truncated bool
	fired     bool
	notify    func()
}

func newStdoutCapture(budget int64, notify func()) *stdoutCapture {
	return &stdoutCapture{budget: budget, notify: notify}
}

func (c *stdoutCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	if !c.truncated {
		remaining := c.budget - int64(len(c.buf))
		switch {
		case remaining <= 0:
			c.truncated = true
		case int64(len(p)) > remaining:
			c.buf = append(c.buf, p[:remaining]...)
			c.truncated = true
		default:
			c.buf = append(c.buf, p...)
		}
	}
	fire := c.truncated && !c.fired
	if fire {
		c.fired = true
	}
	c.mu.Unlock()
	if fire && c.notify != nil {
		c.notify()
	}
	return len(p), nil
}

func (c *stdoutCapture) Truncated() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.truncated
}

func (c *stdoutCapture) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.truncated {
		return string(trimIncompleteSuffix(c.buf))
	}
	return string(c.buf)
}

// trimIncompleteSuffix removes a trailing partial UTF-8 rune from a prefix cut
// at an arbitrary byte boundary. Trailing invalid bytes that are not part of a
// multibyte sequence are left alone.
func trimIncompleteSuffix(b []byte) []byte {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if !utf8.RuneStart(b[i]) {
			continue
		}
		if !utf8.FullRune(b[i:]) {
			return b[:i]
		}
		return b
	}
	return b
}

// tailCapture retains the last budget bytes of a stream. lost records that
// bytes were dropped from the front, so the tail may begin mid-rune.
type tailCapture struct {
	mu     sync.Mutex
	buf    []byte
	budget int64
	lost   bool
}

func newTailCapture(budget int64) *tailCapture {
	return &tailCapture{budget: budget}
}

func (c *tailCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.budget <= 0 {
		if len(p) > 0 {
			c.lost = true
		}
		return len(p), nil
	}
	if int64(len(p)) >= c.budget {
		if len(c.buf) > 0 || int64(len(p)) > c.budget {
			c.lost = true
		}
		c.buf = append(c.buf[:0], p[int64(len(p))-c.budget:]...)
		return len(p), nil
	}
	if excess := int64(len(c.buf)) + int64(len(p)) - c.budget; excess > 0 {
		copy(c.buf, c.buf[excess:])
		c.buf = c.buf[:int64(len(c.buf))-excess]
		c.lost = true
	}
	c.buf = append(c.buf, p...)
	return len(p), nil
}

func (c *tailCapture) Tail() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.lost {
		return string(c.buf)
	}
	return string(trimLeadingContinuation(c.buf))
}

// trimLeadingContinuation drops UTF-8 continuation bytes left at the front by
// cutting a stream at an arbitrary byte boundary.
func trimLeadingContinuation(b []byte) []byte {
	for len(b) > 0 && b[0]&0xC0 == 0x80 {
		b = b[1:]
	}
	return b
}
