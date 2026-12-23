package host

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// botChatEnv builds the icodectl environment for one Bot chat. The host mints
// a bot-scoped token over its existing control connection, so the CLI never
// receives host credentials or user sessions.
func (a *Agent) botChatEnv(ctx context.Context, botID, chatID string) (map[string]string, error) {
	conn := a.currentConn()
	if conn == nil {
		return nil, fmt.Errorf("control connection is unavailable")
	}
	callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var minted protocol.BotCLITokenResult
	if err := conn.Call(callCtx, protocol.MethodHostBotCLIToken,
		protocol.BotCLITokenParams{BotID: botID, ChatID: chatID}, &minted); err != nil {
		return nil, err
	}
	if strings.TrimSpace(minted.Token) == "" {
		return nil, fmt.Errorf("API returned an empty bot CLI token")
	}
	command, dir := a.botCLICommand()
	env := map[string]string{
		"ICODE_CLI_COMMAND": command,
		"ICODE_API_URL":     a.identity.APIURL,
		"ICODE_BOT_TOKEN":   minted.Token,
		"ICODE_BOT_ID":      botID,
		"ICODE_BOT_CHAT_ID": chatID,
	}
	if strings.TrimSpace(a.opts.CAFile) != "" {
		env["ICODE_API_CA"] = a.opts.CAFile
	}
	if dir != "" {
		path := dir
		if existing := os.Getenv("PATH"); existing != "" {
			path += string(os.PathListSeparator) + existing
		}
		env["PATH"] = path
		if runtime.GOOS == "windows" {
			// Node preserves the Windows spelling ("Path") from its own env;
			// setting both keys with the same value keeps either lookup intact.
			env["Path"] = path
		}
	}
	return env, nil
}

// botCLICommand picks the command Bot shells should run. A packaged sibling
// icodectl is preferred; otherwise the host binary exposes the same CLI as a
// hidden `bot-cli` subcommand, so managed WSL and remote hosts need no extra
// deployment.
func (a *Agent) botCLICommand() (command, dir string) {
	if override := strings.TrimSpace(a.opts.CLICommand); override != "" {
		if exe, err := os.Executable(); err == nil {
			dir = filepath.Dir(exe)
		}
		return override, dir
	}
	exe, err := os.Executable()
	if err != nil || exe == "" {
		return "icodectl", ""
	}
	dir = filepath.Dir(exe)
	sibling := "icodectl"
	name := filepath.Base(exe)
	ext := filepath.Ext(name)
	if runtime.GOOS == "windows" {
		sibling += ".exe"
	}
	if info, statErr := os.Stat(filepath.Join(dir, sibling)); statErr == nil && info.Mode().IsRegular() {
		return "icodectl", dir
	}
	base := strings.TrimSuffix(name, ext)
	if base == "" {
		base = "icodelet"
	}
	return base + " bot-cli", dir
}
