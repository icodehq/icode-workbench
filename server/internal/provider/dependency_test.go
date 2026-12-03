package provider

import (
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestStdlibOnly keeps provider a self-contained model-access translator.
func TestStdlibOnly(t *testing.T) {
	const modulePrefix = "github.com/icodehq/icode-workbench/server/internal/"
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
				t.Errorf("%s imports %s; provider must not run processes", name, path)
			case strings.HasPrefix(path, modulePrefix):
				t.Errorf("%s imports internal package %s", name, path)
			case strings.Contains(strings.Split(path, "/")[0], "."):
				t.Errorf("%s imports third-party package %s", name, path)
			}
		}
	}
}
