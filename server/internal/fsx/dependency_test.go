package fsx

import (
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestFsnotifyImportIsolation keeps the native backend replaceable: only
// watch_native.go may import fsnotify.
func TestFsnotifyImportIsolation(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	const fsnotify = "github.com/fsnotify/fsnotify"
	fset := token.NewFileSet()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || name == "watch_native.go" {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("ParseFile(%s): %v", name, err)
		}
		for _, spec := range file.Imports {
			if strings.Trim(spec.Path.Value, `"`) == fsnotify {
				t.Errorf("%s imports fsnotify; only watch_native.go may", name)
			}
		}
	}
}
