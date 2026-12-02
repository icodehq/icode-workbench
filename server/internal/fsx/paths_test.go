package fsx

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidatePath(t *testing.T) {
	valid := []string{"a", "a/b", "a b", "ümlaut", "a.b", ".hidden", ".gitignore", "a-b_c"}
	for _, path := range valid {
		if _, err := validatePath(path, false, "linux", 4096); err != nil {
			t.Fatalf("validatePath(%q): %v", path, err)
		}
	}
	if got, err := validatePath("", true, "linux", 4096); err != nil || got != "" {
		t.Fatalf("root path = %q, %v", got, err)
	}
	invalid := []string{
		"", "/a", "../a", "a/../b", "a/./b", "a//b", "a/", `a\b`, "C:/a",
		"a\x00b", strings.Repeat("a", 4097),
	}
	for _, path := range invalid {
		_, err := validatePath(path, false, "linux", 4096)
		if !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("validatePath(%q) = %v, want ErrInvalidArgument", path, err)
		}
	}
	if _, err := validatePath("", false, "linux", 4096); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("empty non-root path = %v", err)
	}
}

func TestValidateWindowsPath(t *testing.T) {
	invalid := []string{"a:b", "con", "CON.txt", "aux", "lpt9.log", "a?", "a.", "a "}
	for _, path := range invalid {
		if _, err := validatePath(path, false, "windows", 4096); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("windows path %q = %v, want ErrInvalidArgument", path, err)
		}
	}
	valid := []string{"a/b", "conx", "a.b", "COM10", "directory/file.txt"}
	for _, path := range valid {
		if _, err := validatePath(path, false, "windows", 4096); err != nil {
			t.Fatalf("windows path %q: %v", path, err)
		}
	}
}

func TestCanonicalKey(t *testing.T) {
	if got := canonicalKey("/A/B/../C", "linux"); got != filepath.Clean("/A/B/../C") {
		t.Fatalf("linux key = %q", got)
	}
	if got := canonicalKey("/A/B", "windows"); got != strings.ToLower(filepath.Clean("/A/B")) {
		t.Fatalf("windows key = %q", got)
	}
}

func TestContainedLinkTarget(t *testing.T) {
	cases := []struct {
		dir    string
		target string
		want   bool
	}{
		{"", "a", true},
		{"", "a/b", true},
		{"a/b", "../c", true},
		{"a/b", "../../c", true},
		{"a", "../../c", false},
		{"a/b", "../../../c", false},
		{"", "../c", false},
		{"a", "/etc/passwd", false},
		{"a", `..\c`, false},
		{"a", "C:/x", false},
		{"a", "", false},
	}
	for _, tc := range cases {
		if got := containedLinkTarget(tc.dir, tc.target); got != tc.want {
			t.Fatalf("containedLinkTarget(%q,%q) = %v, want %v", tc.dir, tc.target, got, tc.want)
		}
	}
}

func TestWindowsReservedNames(t *testing.T) {
	for _, name := range []string{"CON", "con", "PRN", "AUX", "NUL", "COM1", "LPT9"} {
		if !isWindowsReservedName(name) {
			t.Fatalf("%q should be reserved", name)
		}
	}
	for _, name := range []string{"CONX", "COM0", "COM10", "LPT", "file"} {
		if isWindowsReservedName(name) {
			t.Fatalf("%q should not be reserved", name)
		}
	}
}
