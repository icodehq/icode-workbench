package ptyx

// scrollback is a fixed-capacity circular byte ring. It keeps the most recent
// bytes written and counts everything it had to evict, so an attach can tell a
// client whether its snapshot starts at the beginning of the session.
type scrollback struct {
	buf     []byte
	start   int
	size    int
	evicted int64
}

func newScrollback(capacity int) *scrollback {
	if capacity <= 0 {
		capacity = defaultScrollbackBytes
	}
	return &scrollback{buf: make([]byte, capacity)}
}

// write appends p, evicting the oldest bytes when the ring is full.
func (r *scrollback) write(p []byte) {
	if len(p) == 0 {
		return
	}
	capacity := len(r.buf)
	if len(p) >= capacity {
		// Only the tail can survive. Count the previous contents plus the
		// prefix of p that is immediately discarded.
		r.evicted += int64(r.size) + int64(len(p)-capacity)
		copy(r.buf, p[len(p)-capacity:])
		r.start = 0
		r.size = capacity
		return
	}
	if overflow := r.size + len(p) - capacity; overflow > 0 {
		r.start = (r.start + overflow) % capacity
		r.size -= overflow
		r.evicted += int64(overflow)
	}
	end := (r.start + r.size) % capacity
	if n := copy(r.buf[end:], p); n < len(p) {
		copy(r.buf, p[n:])
	}
	r.size += len(p)
}

// snapshot returns the ring contents in order and the total number of bytes
// evicted since the session started. When evicted is non-zero the snapshot is
// advanced to a UTF-8 boundary so a text client does not start mid-rune.
func (r *scrollback) snapshot() ([]byte, int64) {
	out := make([]byte, r.size)
	n := copy(out, r.buf[r.start:min(r.start+r.size, len(r.buf))])
	if n < len(out) {
		copy(out[n:], r.buf[:len(out)-n])
	}
	if r.evicted > 0 {
		out = trimUTF8Start(out)
	}
	return out, r.evicted
}

// trimUTF8Start drops up to three leading continuation bytes. It cannot repair
// a snapshot that begins in the middle of an escape sequence; that limitation
// is documented and a rendered emulator is a later layer.
func trimUTF8Start(p []byte) []byte {
	i := 0
	for i < len(p) && i < 3 && p[i]&0xc0 == 0x80 {
		i++
	}
	if i == len(p) {
		return p
	}
	return p[i:]
}
