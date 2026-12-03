package api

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
			case "github.com/icodehq/icode-workbench/server/internal/host",
				"github.com/icodehq/icode-workbench/server/internal/workspace",
				"github.com/icodehq/icode-workbench/server/internal/session",
				"github.com/icodehq/icode-workbench/server/internal/hostdata":
				t.Errorf("%s imports %q; the API must not link host runtime packages", name, path)
			}
		}
	}
}
