package ptyx

import (
	"bytes"
	"testing"
)

func TestScrollbackWritesAndSnapshots(t *testing.T) {
	r := newScrollback(8)
	r.write([]byte("abc"))
	snapshot, evicted := r.snapshot()
	if string(snapshot) != "abc" || evicted != 0 {
		t.Fatalf("snapshot = %q, evicted = %d; want abc, 0", snapshot, evicted)
	}
	r.write([]byte("def"))
	snapshot, _ = r.snapshot()
	if string(snapshot) != "abcdef" {
		t.Fatalf("snapshot = %q, want abcdef", snapshot)
	}
}

func TestScrollbackWrapsAndEvicts(t *testing.T) {
	r := newScrollback(8)
	r.write([]byte("abcdef"))
	r.write([]byte("ghij"))
	snapshot, evicted := r.snapshot()
	if string(snapshot) != "cdefghij" {
		t.Fatalf("snapshot = %q, want cdefghij", snapshot)
	}
	if evicted != 2 {
		t.Fatalf("evicted = %d, want 2", evicted)
	}
	if !bytes.Equal(snapshot, []byte("cdefghij")) {
		t.Fatalf("snapshot bytes = %v", snapshot)
	}
}

func TestScrollbackOversizedWriteKeepsTail(t *testing.T) {
	r := newScrollback(8)
	r.write([]byte("0123456789"))
	snapshot, evicted := r.snapshot()
	if string(snapshot) != "23456789" {
		t.Fatalf("snapshot = %q, want 23456789", snapshot)
	}
	if evicted != 2 {
		t.Fatalf("evicted = %d, want 2", evicted)
	}

	r = newScrollback(4)
	r.write([]byte("ab"))
	r.write([]byte("0123456789"))
	snapshot, evicted = r.snapshot()
	if string(snapshot) != "6789" || evicted != 8 {
		t.Fatalf("snapshot = %q, evicted = %d; want 6789, 8", snapshot, evicted)
	}
}

func TestScrollbackManySmallWrites(t *testing.T) {
	r := newScrollback(5)
	for _, s := range []string{"a", "b", "c", "d", "e", "f", "g"} {
		r.write([]byte(s))
	}
	snapshot, evicted := r.snapshot()
	if string(snapshot) != "cdefg" || evicted != 2 {
		t.Fatalf("snapshot = %q, evicted = %d; want cdefg, 2", snapshot, evicted)
	}
}

func TestScrollbackTrimsPartialUTF8(t *testing.T) {
	r := newScrollback(4)
	r.write([]byte("é"))   // 0xc3 0xa9
	r.write([]byte("abc")) // evicts 0xc3
	snapshot, evicted := r.snapshot()
	if string(snapshot) != "abc" {
		t.Fatalf("snapshot = %q, want abc", snapshot)
	}
	if evicted != 1 {
		t.Fatalf("evicted = %d, want 1", evicted)
	}
}

func TestScrollbackEmpty(t *testing.T) {
	r := newScrollback(4)
	snapshot, evicted := r.snapshot()
	if len(snapshot) != 0 || evicted != 0 {
		t.Fatalf("snapshot = %q, evicted = %d; want empty, 0", snapshot, evicted)
	}
}
