//go:build !windows

package execx

import (
	"os"
	"path/filepath"
	"testing"
)

func writeScript(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

func TestResolveFindsExecutableOnPath(t *testing.T) {
	dir := t.TempDir()
	script := filepath.Join(dir, "bin", "mytool")
	writeScript(t, script, "#!/bin/sh\nexit 0\n", 0o755)

	got, err := resolveExecutable("mytool", dir, []string{"PATH=" + filepath.Join(dir, "bin")})
	if err != nil {
		t.Fatalf("resolveExecutable: %v", err)
	}
	if got != script {
		t.Fatalf("got %q, want %q", got, script)
	}
}

func TestResolveSkipsNonExecutable(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	writeScript(t, filepath.Join(bin, "mytool"), "#!/bin/sh\n", 0o644)
	if _, err := resolveExecutable("mytool", dir, []string{"PATH=" + bin}); err == nil {
		t.Fatal("expected an error for a non-executable file")
	}
}

func TestResolveSkipsEmptyPathEntries(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	script := filepath.Join(bin, "mytool")
	writeScript(t, script, "#!/bin/sh\n", 0o755)

	got, err := resolveExecutable("mytool", dir, []string{"PATH=:" + bin + ":"})
	if err != nil {
		t.Fatalf("resolveExecutable: %v", err)
	}
	if got != script {
		t.Fatalf("got %q, want %q", got, script)
	}
}

func TestResolveRelativePathEntryIsChildRelative(t *testing.T) {
	dir := t.TempDir()
	writeScript(t, filepath.Join(dir, "bin", "mytool"), "#!/bin/sh\n", 0o755)

	got, err := resolveExecutable("mytool", dir, []string{"PATH=bin"})
	if err != nil {
		t.Fatalf("resolveExecutable: %v", err)
	}
	if want := filepath.Join(dir, "bin", "mytool"); got != want {
		t.Fatalf("got %q, want %q (relative PATH entries resolve against the child's dir)", got, want)
	}
}

func TestResolveExplicitPaths(t *testing.T) {
	dir := t.TempDir()
	absolute := filepath.Join(dir, "tool")
	writeScript(t, absolute, "#!/bin/sh\n", 0o755)

	got, err := resolveExecutable(absolute, dir, nil)
	if err != nil {
		t.Fatalf("absolute resolve: %v", err)
	}
	if got != absolute {
		t.Fatalf("absolute resolve = %q, want %q", got, absolute)
	}

	relative := filepath.Join("sub", "tool")
	writeScript(t, filepath.Join(dir, relative), "#!/bin/sh\n", 0o755)
	got, err = resolveExecutable(relative, dir, nil)
	if err != nil {
		t.Fatalf("relative resolve: %v", err)
	}
	if want := filepath.Join(dir, relative); got != want {
		t.Fatalf("relative resolve = %q, want %q", got, want)
	}
}

func TestResolveSkipsDirectories(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "bin", "mytool"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveExecutable("mytool", dir, []string{"PATH=" + filepath.Join(dir, "bin")}); err == nil {
		t.Fatal("expected an error for a directory")
	}
}

func TestResolveRequiresPath(t *testing.T) {
	dir := t.TempDir()
	if _, err := resolveExecutable("mytool", dir, []string{"HOME=/tmp"}); err == nil {
		t.Fatal("expected an error when PATH is not set")
	}
}
