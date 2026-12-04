package fsx

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeSearchFixture(t *testing.T, root string) {
	t.Helper()
	files := map[string]string{
		"main.go":           "package main\nfunc Hello() {}\nhello world\n",
		"src/util.go":       "package src\n// hello helper\n",
		"src/notes.md":      "hello from markdown\n",
		"node_modules/x.js": "hello ignored\n",
		"binary.bin":        string([]byte{0, 1, 2}),
	}
	for path, content := range files {
		full := filepath.Join(root, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSearchLiteralAndFilters(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	writeSearchFixture(t, root)

	result, err := workspace.Search(context.Background(), SearchOptions{Query: "hello"})
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(result.Matches) != 4 {
		t.Fatalf("matches = %+v", result.Matches)
	}
	for _, match := range result.Matches {
		if match.Path == "node_modules/x.js" {
			t.Fatalf("skip directory was searched: %+v", match)
		}
		if match.Path == "binary.bin" {
			t.Fatalf("binary file was searched")
		}
	}
	if len(result.Matches) < 2 || result.Matches[0].Path != "main.go" ||
		result.Matches[0].Line != 2 || result.Matches[0].Column != 6 {
		t.Fatalf("first match = %+v", result.Matches)
	}

	limited, err := workspace.Search(context.Background(), SearchOptions{Query: "hello", Limit: 1})
	if err != nil || len(limited.Matches) != 1 || !limited.Truncated {
		t.Fatalf("limited = %+v, err = %v", limited, err)
	}

	filtered, err := workspace.Search(context.Background(), SearchOptions{
		Query: "hello", Include: []string{"*.md"},
	})
	if err != nil || len(filtered.Matches) != 1 || filtered.Matches[0].Path != "src/notes.md" {
		t.Fatalf("filtered = %+v, err = %v", filtered, err)
	}

	excluded, err := workspace.Search(context.Background(), SearchOptions{
		Query: "hello", Exclude: []string{"src"},
	})
	if err != nil || len(excluded.Matches) != 2 || excluded.Matches[0].Path != "main.go" {
		t.Fatalf("excluded = %+v, err = %v", excluded, err)
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	result, err = workspace.Search(cancelled, SearchOptions{Query: "hello"})
	if err != nil || !result.Cancelled {
		t.Fatalf("cancelled = %+v, err = %v", result, err)
	}
}

func TestSearchCaseWholeWordAndRegex(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	writeSearchFixture(t, root)

	caseSensitive, err := workspace.Search(context.Background(), SearchOptions{
		Query: "hello", CaseSensitive: true,
	})
	if err != nil || len(caseSensitive.Matches) != 3 {
		t.Fatalf("case-sensitive = %+v, err = %v", caseSensitive, err)
	}

	wholeWord, err := workspace.Search(context.Background(), SearchOptions{
		Query: "hell", WholeWord: true,
	})
	if err != nil || len(wholeWord.Matches) != 0 {
		t.Fatalf("whole word = %+v, err = %v", wholeWord, err)
	}

	regex, err := workspace.Search(context.Background(), SearchOptions{
		Query: `h[a-z]+o`, Regex: true,
	})
	if err != nil || len(regex.Matches) == 0 {
		t.Fatalf("regex = %+v, err = %v", regex, err)
	}

	if _, err := workspace.Search(context.Background(), SearchOptions{
		Query: "(", Regex: true,
	}); err == nil {
		t.Fatal("invalid regex succeeded")
	}
}

func TestReplaceLiteral(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	writeSearchFixture(t, root)

	result, err := workspace.Replace(context.Background(), ReplaceOptions{
		Query: "hello", Replacement: "hi", Paths: []string{"main.go", "src/notes.md"},
	})
	if err != nil {
		t.Fatalf("Replace: %v", err)
	}
	if result.Files != 2 || result.Replacements != 3 {
		t.Fatalf("result = %+v", result)
	}
	content, err := workspace.Read(context.Background(), "main.go")
	if err != nil || string(content.Data) == "" {
		t.Fatal(err)
	}
	if got := string(content.Data); !strings.Contains(got, "hi world") {
		t.Fatalf("main.go = %q", got)
	}
	if _, err := workspace.Replace(context.Background(), ReplaceOptions{
		Query: "x", Replacement: "_", Paths: []string{"binary.bin"},
	}); err != nil {
		t.Fatalf("binary replace returned error: %v", err)
	}
}
