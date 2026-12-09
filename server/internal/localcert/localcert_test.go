package localcert

import (
	"os"
	"runtime"
	"testing"
)

func TestEnsureCreatesAndReusesCertificates(t *testing.T) {
	dir := t.TempDir()
	paths, err := Ensure(dir)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if err := VerifyChain(paths); err != nil {
		t.Fatalf("VerifyChain: %v", err)
	}
	info, err := os.Stat(paths.Key)
	if err != nil {
		t.Fatalf("stat key: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		// Windows has no Unix permission bits; Chmod is a no-op there.
		t.Fatalf("key mode = %o, want 600", info.Mode().Perm())
	}
	first, err := os.ReadFile(paths.CA)
	if err != nil {
		t.Fatal(err)
	}
	again, err := Ensure(dir)
	if err != nil {
		t.Fatalf("Ensure again: %v", err)
	}
	if again != paths {
		t.Fatalf("paths changed: %#v vs %#v", again, paths)
	}
	second, err := os.ReadFile(again.CA)
	if err != nil {
		t.Fatal(err)
	}
	if string(first) != string(second) {
		t.Fatal("CA was regenerated instead of reused")
	}
}
