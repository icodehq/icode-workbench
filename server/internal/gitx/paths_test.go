package gitx

import (
	"errors"
	"testing"
)

func TestValidateRelativePath(t *testing.T) {
	valid := []string{"a.txt", "dir/file.txt", "a b.txt", "ümlaut.txt"}
	for _, path := range valid {
		if err := validateRelativePath(path); err != nil {
			t.Fatalf("validateRelativePath(%q) = %v", path, err)
		}
	}
	invalid := []string{"", "../x", "a/../b", "/abs", `C:\x`, "a\\b", "-n1", "a//b", "a/./b", "a/b/"}
	for _, path := range invalid {
		err := validateRelativePath(path)
		if err == nil {
			t.Fatalf("validateRelativePath(%q) accepted an invalid path", path)
		}
		if !errors.Is(err, ErrOutsideWorktree) {
			t.Fatalf("validateRelativePath(%q) = %v, want ErrOutsideWorktree", path, err)
		}
	}
	if err := validateRev("-n1"); err == nil {
		t.Fatal("validateRev accepted an option-like revision")
	}
	if err := validateOID("xyz"); err == nil {
		t.Fatal("validateOID accepted a non-oid")
	}
	if err := validateOID("0123456789abcdef"); err != nil {
		t.Fatalf("validateOID rejected a valid oid: %v", err)
	}
}
