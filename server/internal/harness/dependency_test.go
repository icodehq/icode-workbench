package harness

import (
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestImportBoundary keeps harness a stateless catalog/detection package:
// execx is the only module-internal dependency, there is no os/exec or
// syscall use, and no third-party import enters the package.
func TestImportBoundary(t *testing.T) {
	const (
		modulePrefix = "github.com/icodehq/icode-workbench/server/internal/"
		execxPath    = modulePrefix + "execx"
	)
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	fset := token.NewFileSet()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("ParseFile(%s): %v", name, err)
		}
		for _, spec := range file.Imports {
			path := strings.Trim(spec.Path.Value, `"`)
			switch {
			case path == "os/exec" || path == "syscall":
				t.Errorf("%s imports %s; harness must leave process control to execx/ptyx", name, path)
			case strings.HasPrefix(path, modulePrefix):
				if path != execxPath {
					t.Errorf("%s imports %s; only %s is allowed", name, path, execxPath)
				}
			case strings.Contains(strings.Split(path, "/")[0], "."):
				t.Errorf("%s imports third-party package %s", name, path)
			}
		}
	}
}
