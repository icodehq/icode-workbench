package globx

import "testing"

func TestMatch(t *testing.T) {
	cases := []struct {
		pattern string
		path    string
		want    bool
	}{
		{"*.go", "main.go", true},
		{"*.go", "src/main.go", true},
		{"src/**", "src/a/b.go", true},
		{"src/*", "src/a/b.go", false},
		{"**/*.ts", "a/b/c.ts", true},
		{"a/**/z", "a/b/c/z", true},
		{"a?c", "abc", true},
		{"a?c", "ac", false},
		{"build/", "build/out.js", true},
		{"src", "src/main.go", false},
		{"café/*.txt", "café/readme.txt", true},
		{"日本/**", "日本/a.go", true},
		{"café/*.txt", "cafe/readme.txt", false},
	}
	for _, tc := range cases {
		if got := Match(tc.pattern, tc.path); got != tc.want {
			t.Errorf("Match(%q, %q) = %v, want %v", tc.pattern, tc.path, got, tc.want)
		}
	}
}

func TestMatchAnyNegationAndAncestors(t *testing.T) {
	patterns := []string{"*.go", "!vendor/**"}
	if !MatchAny(patterns, "main.go", false) {
		t.Fatal("expected main.go to match *.go")
	}
	if MatchAny(patterns, "vendor/main.go", false) {
		t.Fatal("expected !vendor/** to exclude")
	}
	if !MatchAny([]string{"node_modules"}, "node_modules/pkg/a.js", true) {
		t.Fatal("expected ancestor-aware exclude")
	}
	if MatchAny([]string{"node_modules"}, "src/a.js", true) {
		t.Fatal("unexpected sibling exclude")
	}
}
