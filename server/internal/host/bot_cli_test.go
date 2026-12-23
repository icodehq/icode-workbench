package host

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestBotChatEnvMintsTokenAndInjectsCLI(t *testing.T) {
	var got protocol.BotCLITokenParams
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := protocol.Accept(w, r, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				if method != protocol.MethodHostBotCLIToken {
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
				if err := protocol.Decode(params, &got); err != nil {
					return nil, err
				}
				return protocol.BotCLITokenResult{
					Token: "bcl_signed", ExpiresAt: time.Now().Add(time.Hour),
				}, nil
			},
		})
		if err != nil {
			return
		}
		<-conn.Done()
	}))
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http")
	conn, err := protocol.Dial(context.Background(), wsURL, nil, protocol.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	agent := &Agent{
		identity: Identity{APIURL: "https://api.example.test"},
		opts:     Options{CAFile: "/tmp/icode-ca.pem"},
	}
	agent.setConn(conn)
	env, err := agent.botChatEnv(context.Background(), "bot_nova", "ses_home")
	if err != nil {
		t.Fatal(err)
	}
	if got.BotID != "bot_nova" || got.ChatID != "ses_home" {
		t.Fatalf("token params = %+v", got)
	}
	if env["ICODE_BOT_TOKEN"] != "bcl_signed" || env["ICODE_BOT_ID"] != "bot_nova" ||
		env["ICODE_BOT_CHAT_ID"] != "ses_home" || env["ICODE_API_URL"] != "https://api.example.test" ||
		env["ICODE_API_CA"] != "/tmp/icode-ca.pem" {
		t.Fatalf("env = %+v", env)
	}
	if env["ICODE_CLI_COMMAND"] == "" {
		t.Fatalf("missing CLI command: %+v", env)
	}
	exe, _ := os.Executable()
	if !strings.Contains(env["PATH"], filepath.Dir(exe)) {
		t.Fatalf("PATH does not include host binary dir: %q", env["PATH"])
	}

	override := &Agent{opts: Options{CLICommand: "icodectl-dev"}}
	command, _ := override.botCLICommand()
	if command != "icodectl-dev" {
		t.Fatalf("command override = %q", command)
	}
}
