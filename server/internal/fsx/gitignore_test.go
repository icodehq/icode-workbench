package fsx

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func matchesIgnore(pattern, target string, isDir bool) bool {
	matched, value := matchPatterns(parseGitignore([]byte(pattern)), target, "", isDir)
	return matched && value
}

func TestGitignorePatterns(t *testing.T) {
	cases := []struct {
		pattern string
		target  string
		isDir   bool
		want    bool
	}{
		{"*.log", "a.log", false, true},
		{"*.log", "dir/a.log", false, true},
		{"*.log", "a.txt", false, false},
		{"/root.txt", "root.txt", false, true},
		{"/root.txt", "dir/root.txt", false, false},
		{"dir/file.txt", "dir/file.txt", false, true},
		{"dir/file.txt", "file.txt", false, false},
		{"build/", "build", true, true},
		{"build/", "build", false, false},
		{"build/", "a/build", true, true},
		{"**/temp", "temp", false, true},
		{"**/temp", "a/temp", false, true},
		{"**/temp", "a/b/temp", false, true},
		{"a/**/b", "a/b", false, true},
		{"a/**/b", "a/x/b", false, true},
		{"a/**/b", "a/x/y/b", false, true},
		{"a/**", "a/x", false, true},
		{"a/**", "a", true, false},
		{"!keep.log", "keep.log", false, false},
		{`\#literal`, "#literal", false, true},
		{`\!literal`, "!literal", false, true},
		{`foo\ `, "foo ", false, true},
		{"[abc].txt", "a.txt", false, true},
		{"[abc].txt", "d.txt", false, false},
		{"[!a].txt", "b.txt", false, true},
		{"[!a].txt", "a.txt", false, false},
		{"*.log\r\n!keep.log", "keep.log", false, false},
		{"# comment\n*.log", "a.log", false, true},
	}
	for _, tc := range cases {
		if got := matchesIgnore(tc.pattern, tc.target, tc.isDir); got != tc.want {
			t.Fatalf("pattern %q target %q dir=%v = %v, want %v", tc.pattern, tc.target, tc.isDir, got, tc.want)
		}
	}
}

func TestGitignoreParentRule(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	mustWrite(t, root, ".gitignore", "build/\n!build/keep.txt\n")
	if err := os.MkdirAll(filepath.Join(root, "build"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	mustWrite(t, root, "build/keep.txt", "x")
	if !workspace.Ignored("build") {
		t.Fatal("build should be ignored")
	}
	if !workspace.Ignored("build/keep.txt") {
		t.Fatal("a negated child cannot re-include an ignored parent")
	}
}

func TestGitignoreMatchesGit(t *testing.T) {
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	runGit(t, gitPath, root, "init", "-q")
	writeIgnoreFixture(t, root)

	candidates := []string{
		".gitignore", "a.log", "keep.log", "root.txt", "dir/root.txt",
		"build", "build/x", "dir/build", "dir/build/x", "temp", "dir/temp",
		"a", "a/b", "a/x", "a/x/b", "a/x/y", "a/x/y/b", "#literal",
		"a.txt", "b.txt", "d.txt",
		"nested", "nested/.gitignore", "nested/nested.log", "nested/other.log",
		"nested/local.txt", "nested/dir", "nested/dir/local.txt",
		"nested/sub", "nested/sub/x",
	}
	expected := gitIgnoredSet(t, gitPath, root, candidates)
	for _, path := range candidates {
		want := expected[path]
		if got := workspace.Ignored(path); got != want {
			t.Errorf("Ignored(%q) = %v, git says %v", path, got, want)
		}
	}
}

func writeIgnoreFixture(t *testing.T, root string) {
	t.Helper()
	mustWrite(t, root, ".gitignore", strings.Join([]string{
		"*.log",
		"!keep.log",
		"/root.txt",
		"build/",
		"**/temp",
		"a/**/b",
		`\#literal`,
		"[abc].txt",
	}, "\n")+"\n")
	mustWrite(t, root, "nested/.gitignore", "!nested.log\n/local.txt\nsub/\n")
	for _, dir := range []string{"build", "dir", "dir/build", "a", "a/x", "a/x/y", "nested", "nested/dir", "nested/sub"} {
		if err := os.MkdirAll(filepath.Join(root, filepath.FromSlash(dir)), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
	}
	for _, file := range []string{
		"a.log", "keep.log", "root.txt", "dir/root.txt", "build/x", "dir/build/x",
		"temp", "dir/temp", "a/b", "a/x/b", "a/x/y/b", "#literal",
		"a.txt", "b.txt", "d.txt", "nested/nested.log", "nested/other.log",
		"nested/local.txt", "nested/dir/local.txt", "nested/sub/x",
	} {
		mustWrite(t, root, file, "x")
	}
}

func gitIgnoredSet(t *testing.T, gitPath, root string, candidates []string) map[string]bool {
	t.Helper()
	input := strings.Join(candidates, "\x00") + "\x00"
	command := exec.Command(gitPath, "-C", root, "check-ignore", "--no-index", "-z", "--stdin")
	command.Stdin = strings.NewReader(input)
	home := t.TempDir()
	command.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "LC_ALL=C", "HOME="+home, "XDG_CONFIG_HOME="+home)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr
	err := command.Run()
	if err != nil {
		if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 1 {
			t.Fatalf("git check-ignore: %v: %s", err, stderr.String())
		}
	}
	ignored := make(map[string]bool)
	for _, path := range strings.Split(stdout.String(), "\x00") {
		if path != "" {
			ignored[path] = true
		}
	}
	return ignored
}

func TestGitignoreCaseInsensitive(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true, CaseInsensitive: true},
	})
	mustWrite(t, root, ".gitignore", "*.LOG\n")
	mustWrite(t, root, "a.log", "x")
	if !workspace.Ignored("a.log") {
		t.Fatal("case-insensitive pattern should ignore a.log")
	}
}

func TestExtraPatterns(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{
			RespectGitignore: true,
			ExtraPatterns:    []string{"*.tmp", "!keep.tmp"},
		},
	})
	mustWrite(t, root, "a.tmp", "x")
	mustWrite(t, root, "keep.tmp", "x")
	if !workspace.Ignored("a.tmp") {
		t.Fatal("extra pattern should ignore a.tmp")
	}
	if workspace.Ignored("keep.tmp") {
		t.Fatal("extra pattern negation should keep keep.tmp")
	}
}

func TestIgnoreCacheInvalidation(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	mustWrite(t, root, ".gitignore", "*.log\n")
	mustWrite(t, root, "a.log", "x")
	if !workspace.Ignored("a.log") {
		t.Fatal("a.log should be ignored")
	}
	if _, err := workspace.Write(context.Background(), ".gitignore", []byte("*.txt\n"), WriteOptions{}); err != nil {
		t.Fatalf("rewrite .gitignore: %v", err)
	}
	// The matcher is invalidated by the watch pump; direct writes must call
	// UpdateIgnore or the watcher. Simulate the watcher invalidation here.
	workspace.ignore().invalidate(".gitignore")
	if workspace.Ignored("a.log") {
		t.Fatal("a.log should be visible after the ignore file changed")
	}
	if !workspace.Ignored("a.txt") {
		t.Fatal("a.txt should be ignored after the ignore file changed")
	}
}

func runGit(t *testing.T, gitPath, dir string, args ...string) {
	t.Helper()
	command := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
	command.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "LC_ALL=C")
	var stderr bytes.Buffer
	command.Stderr = &stderr
	if err := command.Run(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, stderr.String())
	}
}
