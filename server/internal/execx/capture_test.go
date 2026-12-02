package execx

import (
	"testing"
	"unicode/utf8"
)

func TestStdoutCaptureExactBudget(t *testing.T) {
	fires := 0
	c := newStdoutCapture(4, func() { fires++ })
	if _, err := c.Write([]byte("abcd")); err != nil {
		t.Fatal(err)
	}
	if c.Truncated() {
		t.Fatal("truncated at exactly the budget")
	}
	if c.String() != "abcd" {
		t.Fatalf("String = %q", c.String())
	}

	if _, err := c.Write([]byte("efgh")); err != nil {
		t.Fatal(err)
	}
	if !c.Truncated() {
		t.Fatal("overflow was not flagged")
	}
	if c.String() != "abcd" {
		t.Fatalf("String after overflow = %q, want %q", c.String(), "abcd")
	}
	if fires != 1 {
		t.Fatalf("notify fired %d times, want 1", fires)
	}

	if _, err := c.Write([]byte("ij")); err != nil {
		t.Fatal(err)
	}
	if fires != 1 {
		t.Fatalf("notify fired %d times after further writes, want 1", fires)
	}
}

func TestStdoutCaptureKeepsExactPrefix(t *testing.T) {
	c := newStdoutCapture(4, nil)
	c.Write([]byte("ab"))
	c.Write([]byte("cdef"))
	if !c.Truncated() {
		t.Fatal("overflow was not flagged")
	}
	if c.String() != "abcd" {
		t.Fatalf("String = %q, want %q", c.String(), "abcd")
	}
}

func TestStdoutCaptureTrimAtUTF8Boundary(t *testing.T) {
	tests := []struct {
		name   string
		budget int64
		data   string
		want   string
		trunc  bool
	}{
		{"cut inside two-byte rune", 2, "aé", "a", true},
		{"budget smaller than one rune", 1, "é", "", true},
		{"fits exactly", 3, "aé", "aé", false},
		{"three-byte rune fits exactly", 4, "a€", "a€", false},
		{"cut inside three-byte rune", 3, "a€", "a", true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c := newStdoutCapture(tc.budget, nil)
			c.Write([]byte(tc.data))
			if c.Truncated() != tc.trunc {
				t.Fatalf("Truncated = %v, want %v", c.Truncated(), tc.trunc)
			}
			if c.String() != tc.want {
				t.Fatalf("String = %q, want %q", c.String(), tc.want)
			}
			if !utf8.ValidString(c.String()) {
				t.Fatalf("String %q is not valid UTF-8", c.String())
			}
		})
	}
}

func TestStdoutCaptureLeavesNonUTF8Alone(t *testing.T) {
	c := newStdoutCapture(8, nil)
	c.Write([]byte{0x80, 0x41})
	if c.String() != string([]byte{0x80, 0x41}) {
		t.Fatalf("String = %q, want raw bytes", c.String())
	}
}

func TestTailCaptureKeepsLastBytes(t *testing.T) {
	c := newTailCapture(4)
	c.Write([]byte("012345"))
	if c.Tail() != "2345" {
		t.Fatalf("Tail = %q, want %q", c.Tail(), "2345")
	}
	c.Write([]byte("6789"))
	if c.Tail() != "6789" {
		t.Fatalf("Tail = %q, want %q", c.Tail(), "6789")
	}
}

func TestTailCaptureTrimsLeadingPartialRune(t *testing.T) {
	c := newTailCapture(1)
	c.Write([]byte("é"))
	if c.Tail() != "" {
		t.Fatalf("Tail = %q, want empty", c.Tail())
	}
}

func TestTailCapturePreservesBytesWithoutLoss(t *testing.T) {
	c := newTailCapture(8)
	c.Write([]byte{0x80, 0x41})
	if c.Tail() != string([]byte{0x80, 0x41}) {
		t.Fatalf("Tail = %q, want raw bytes", c.Tail())
	}
}

func TestTailCaptureExactBudgetAtStreamStart(t *testing.T) {
	c := newTailCapture(2)
	c.Write([]byte{0x80, 0x41})
	if c.Tail() != string([]byte{0x80, 0x41}) {
		t.Fatalf("Tail = %q; the process's own leading byte must survive", c.Tail())
	}
}

func TestTailCaptureZeroBudget(t *testing.T) {
	c := newTailCapture(0)
	c.Write([]byte("data"))
	if c.Tail() != "" {
		t.Fatalf("Tail = %q, want empty", c.Tail())
	}
}
