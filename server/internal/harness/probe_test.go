package harness

import (
	"bytes"
	"testing"
)

func TestPrefixCaptureCaps(t *testing.T) {
	var capture prefixCapture
	if err := capture.Write(bytes.Repeat([]byte("a"), probeCaptureBytes+100)); err != nil {
		t.Fatal(err)
	}
	if got := len(capture.buf); got != probeCaptureBytes {
		t.Fatalf("capture length = %d, want %d", got, probeCaptureBytes)
	}
	if err := capture.Write([]byte("more")); err != nil {
		t.Fatal(err)
	}
	if got := len(capture.buf); got != probeCaptureBytes {
		t.Fatalf("capture grew past the cap: %d", got)
	}
}

func TestTrimPartialRune(t *testing.T) {
	tests := []struct {
		name string
		in   []byte
		want string
	}{
		{"empty", nil, ""},
		{"ascii", []byte("ok"), "ok"},
		{"complete rune", []byte("é"), "é"},
		{"partial rune", append([]byte("ok"), 0xe2, 0x82), "ok"},
		{"all invalid", []byte{0xff, 0xfe}, ""},
		{"replacement char", []byte("�"), "�"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := string(trimPartialRune(tc.in)); got != tc.want {
				t.Fatalf("trimPartialRune(%v) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}
