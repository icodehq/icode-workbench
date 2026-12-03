package activity

import (
	_ "embed"
	"encoding/json"
	"path/filepath"
)

//go:embed opencode_tui_plugin.js
var openCodeTUIPluginSource []byte

// installOpenCodeTUI writes the app-owned TUI plugin and the OpenCode TUI
// config that registers it. OPENCODE_TUI_CONFIG points at this file, so the
// user's own TUI config is not edited.
func installOpenCodeTUI(root string) (string, error) {
	pluginPath := filepath.Join(root, "opencode", "icode-opencode-status-tui.js")
	if err := atomicWrite(pluginPath, openCodeTUIPluginSource, 0o600); err != nil {
		return "", err
	}
	config := struct {
		Plugin []string `json:"plugin"`
	}{
		Plugin: []string{fileURL(pluginPath)},
	}
	data, err := json.Marshal(config)
	if err != nil {
		return "", err
	}
	data = append(data, '\n')
	configPath := filepath.Join(root, "opencode", "tui.json")
	if err := atomicWrite(configPath, data, 0o600); err != nil {
		return "", err
	}
	return configPath, nil
}
