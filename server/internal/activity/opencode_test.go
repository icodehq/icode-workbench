package activity

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstallOpenCodeTUI(t *testing.T) {
	root := t.TempDir()
	path, err := installOpenCodeTUI(root)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "tui.json" {
		t.Fatalf("config path = %q", path)
	}
	pluginPath := filepath.Join(root, "opencode", "icode-opencode-status-tui.js")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Plugin []string `json:"plugin"`
	}
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatalf("tui.json is not JSON: %v", err)
	}
	if len(config.Plugin) != 1 || config.Plugin[0] != fileURL(pluginPath) {
		t.Fatalf("plugin entries = %#v", config.Plugin)
	}
	plugin, err := os.ReadFile(pluginPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, marker := range []string{"setupTui", "fetch", "/v1/activity/plugin"} {
		if !strings.Contains(string(plugin), marker) {
			t.Fatalf("embedded TUI plugin is missing %q", marker)
		}
	}
}

func TestFileURL(t *testing.T) {
	if got := fileURL("/tmp/a b/plugin.js"); got != "file:///tmp/a%20b/plugin.js" {
		t.Fatalf("fileURL = %q", got)
	}
}
