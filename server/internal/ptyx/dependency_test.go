package ptyx

import (
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestGoPtyImportIsolation enforces the adapter boundary: only the go_pty*.go
// files may import go-pty. Replacing the PTY backend then touches one adapter
// family instead of the package.
func TestGoPtyImportIsolation(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	const goPty = "github.com/aymanbagabas/go-pty"
	fset := token.NewFileSet()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasPrefix(name, "go_pty") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("ParseFile(%s): %v", name, err)
		}
		for _, spec := range file.Imports {
			if strings.Trim(spec.Path.Value, `"`) == goPty {
				t.Errorf("%s imports go-pty; only go_pty*.go may", name)
			}
		}
	}
}
