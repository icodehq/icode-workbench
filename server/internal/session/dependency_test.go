package session

import (
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPackageDependencies(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), filepath.Join(".", name), nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		for _, imp := range file.Imports {
			path := strings.Trim(imp.Path.Value, `"`)
			switch path {
			case "github.com/icodehq/icode-workbench/server/internal/workspace",
				"github.com/icodehq/icode-workbench/server/internal/gitx",
				"github.com/icodehq/icode-workbench/server/internal/host",
				"github.com/icodehq/icode-workbench/server/internal/api":
				t.Errorf("%s imports %q; session must not perform Git or compose workspace", name, path)
			}
		}
	}
}
