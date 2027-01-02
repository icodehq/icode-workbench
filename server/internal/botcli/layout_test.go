package botcli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type fakeLayoutServer struct {
	mu             sync.Mutex
	revision       int64
	layout         map[string]any
	posts          []map[string]any
	gets           int
	conflictOnce   bool
	forbidden      bool
	responseLayout map[string]any
}

func newFakeLayoutServer() *fakeLayoutServer {
	return &fakeLayoutServer{
		revision: 3,
		layout: map[string]any{
			"version": 1,
			"folders": []map[string]any{{
				"id": "fld_prod", "name": "iCode Product", "icon": "🚀",
				"keys": []string{"hst_1:bot_rex", "hst_1:bot_mia"},
			}},
			"root": []string{"folder:fld_prod", "hst_1:bot_rhea"},
		},
	}
}

func (f *fakeLayoutServer) knownItems() []map[string]any {
	return []map[string]any{
		{"key": "hst_1:bot_rex", "kind": "bot", "name": "Rex", "hostId": "hst_1", "hostName": "Laptop", "hostOnline": true, "botId": "bot_rex"},
		{"key": "hst_1:bot_rhea", "kind": "bot", "name": "Rhea", "hostId": "hst_1", "hostName": "Laptop", "hostOnline": true, "botId": "bot_rhea"},
		{"key": "hst_1:bot_mia", "kind": "bot", "name": "Mia", "hostId": "hst_1", "hostName": "Laptop", "hostOnline": true, "botId": "bot_mia"},
		{"key": "group:hst_1:grp_team", "kind": "group", "name": "iCode Team", "hostId": "hst_1", "hostName": "Laptop", "hostOnline": true, "groupId": "grp_team"},
		{"key": "hst_2:bot_dup1", "kind": "bot", "name": "Twin", "hostId": "hst_2", "hostName": "Workstation", "hostOnline": true, "botId": "bot_dup1"},
		{"key": "hst_3:bot_dup2", "kind": "bot", "name": "Twin", "hostId": "hst_3", "hostName": "Server", "hostOnline": true, "botId": "bot_dup2"},
	}
}

func (f *fakeLayoutServer) view() map[string]any {
	placed := map[string]bool{}
	for _, entry := range f.layout["root"].([]string) {
		if !strings.HasPrefix(entry, "folder:") {
			placed[entry] = true
		}
	}
	for _, raw := range f.layout["folders"].([]map[string]any) {
		for _, key := range raw["keys"].([]string) {
			placed[key] = true
		}
	}
	unplaced := []string{}
	for _, item := range f.knownItems() {
		key := item["key"].(string)
		if !placed[key] {
			unplaced = append(unplaced, key)
		}
	}
	effective := append([]string{}, f.layout["root"].([]string)...)
	effective = append(effective, unplaced...)
	if f.responseLayout != nil {
		f.layout = f.responseLayout
	}
	return map[string]any{
		"layout": f.layout, "revision": f.revision,
		"items": f.knownItems(), "unplaced": unplaced, "effectiveRoot": effective,
	}
}

func (f *fakeLayoutServer) handler(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if f.forbidden {
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
			"code": "forbidden", "message": "permission denied: this bot cannot manage bots; enable Can manage bots in Bot settings",
		}})
		return
	}
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/v1/bot/workbench/layout":
		f.gets++
		_ = json.NewEncoder(w).Encode(f.view())
	case r.Method == http.MethodPost && r.URL.Path == "/v1/bot/workbench/layout/ops":
		body := map[string]any{}
		data, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(data, &body)
		if f.conflictOnce {
			f.conflictOnce = false
			f.revision++
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"code": "layout_conflict", "message": "the sidebar layout changed since it was loaded",
					"details": map[string]any{"layout": f.layout, "revision": f.revision},
				},
				"layout": f.layout, "revision": f.revision,
			})
			return
		}
		revision, _ := body["baseRevision"].(float64)
		if int64(revision) != f.revision {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error":  map[string]any{"code": "layout_conflict", "message": "conflict"},
				"layout": f.layout, "revision": f.revision,
			})
			return
		}
		f.posts = append(f.posts, body)
		f.revision++
		_ = json.NewEncoder(w).Encode(f.view())
	default:
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "not_found", "message": "not found"}})
	}
}

func newFakeLayoutEnv(t *testing.T) (*fakeLayoutServer, func(string) string, func()) {
	t.Helper()
	fake := newFakeLayoutServer()
	server := httptest.NewServer(http.HandlerFunc(fake.handler))
	return fake, testEnv(server.URL), server.Close
}

func lastPostedOp(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	if op, ok := body["op"].(map[string]any); ok {
		return op
	}
	ops, ok := body["ops"].([]any)
	if !ok || len(ops) == 0 {
		t.Fatalf("posted body has no op: %+v", body)
	}
	last, ok := ops[len(ops)-1].(map[string]any)
	if !ok {
		t.Fatalf("last op is not an object: %+v", ops[len(ops)-1])
	}
	return last
}

func TestCLILayoutHelpAndShow(t *testing.T) {
	code, stdout, stderr := invoke(t, func(string) string { return "" }, "", "layout", "help")
	if code != 0 || !strings.Contains(stdout, "layout move") ||
		!strings.Contains(stdout, "folder create") || !strings.Contains(stdout, "--folder") {
		t.Fatalf("layout help: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	code, stdout, stderr = invoke(t, func(string) string { return "" }, "", "help")
	if code != 0 || !strings.Contains(stdout, "layout show") || !strings.Contains(stdout, "layout folder delete") {
		t.Fatalf("top-level help missing layout: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	_, env, closeServer := newFakeLayoutEnv(t)
	defer closeServer()
	code, stdout, stderr = invoke(t, env, "", "layout", "show")
	if code != 0 {
		t.Fatalf("layout show: code=%d stderr=%q", code, stderr)
	}
	for _, want := range []string{
		"revision 3", "[folder] iCode Product", "icon 🚀", "Rex (hst_1/bot_rex)",
		"Mia (hst_1/bot_mia)", "Rhea (hst_1/bot_rhea)", "Unplaced known rows", "Twin (hst_2/bot_dup1)",
		"[unplaced]",
	} {
		if !strings.Contains(stdout, want) {
			t.Fatalf("layout show missing %q:\n%s", want, stdout)
		}
	}
	code, stdout, stderr = invoke(t, env, "", "layout", "show", "--json")
	if code != 0 {
		t.Fatalf("layout show --json: code=%d stderr=%q", code, stderr)
	}
	var decoded cliLayoutView
	if err := json.Unmarshal([]byte(stdout), &decoded); err != nil {
		t.Fatalf("layout show --json invalid: %v\n%s", err, stdout)
	}
	if decoded.Revision != 3 || len(decoded.Items) != 6 || len(decoded.Unplaced) != 3 {
		t.Fatalf("layout json = %+v", decoded)
	}
}

func TestCLILayoutMoveCommandsAndResolution(t *testing.T) {
	fake, env, closeServer := newFakeLayoutEnv(t)
	defer closeServer()

	// Display name, folder by normalized name, --after within the folder.
	code, stdout, stderr := invoke(t, env, "", "layout", "move", "Rex", "--folder", " icode product ", "--after", "Mia")
	if code != 0 || !strings.Contains(stdout, "revision 4") {
		t.Fatalf("move Rex: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op := lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "move_key" || op["key"] != "hst_1:bot_rex" {
		t.Fatalf("op = %+v", op)
	}
	target := op["target"].(map[string]any)
	if target["kind"] != "folder" || target["folderId"] != "fld_prod" {
		t.Fatalf("target = %+v", target)
	}
	placement := op["placement"].(map[string]any)
	if placement["kind"] != "after" || placement["ref"] != "hst_1:bot_mia" {
		t.Fatalf("placement = %+v", placement)
	}

	// Group display name with space into folder --last (default placement too).
	code, stdout, stderr = invoke(t, env, "", "layout", "move", "iCode Team", "--folder", "iCode Product")
	if code != 0 || !strings.Contains(stdout, "Moved iCode Team") {
		t.Fatalf("move group: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["key"] != "group:hst_1:grp_team" || op["placement"].(map[string]any)["kind"] != "last" {
		t.Fatalf("group op = %+v", op)
	}

	// Move to root --after a row: unplaced known rows are materialized first so
	// the effective order matches the desktop sidebar.
	code, stdout, stderr = invoke(t, env, "", "layout", "move", "Rhea", "--folder", "ROOT", "--first")
	if code != 0 {
		t.Fatalf("move to root: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	body := fake.posts[len(fake.posts)-1]
	ops := body["ops"].([]any)
	if len(ops) != 4 {
		t.Fatalf("expected 3 materialize ops + move, got %d: %+v", len(ops), ops)
	}
	firstPre := ops[0].(map[string]any)
	if firstPre["type"] != "move_key" || firstPre["key"] != "group:hst_1:grp_team" {
		t.Fatalf("first pre op = %+v", firstPre)
	}
	if ops[1].(map[string]any)["key"] != "hst_2:bot_dup1" {
		t.Fatalf("second pre op = %+v", ops[1])
	}
	lastOp := ops[len(ops)-1].(map[string]any)
	if lastOp["target"].(map[string]any)["kind"] != "root" || lastOp["placement"].(map[string]any)["kind"] != "first" {
		t.Fatalf("root move op = %+v", lastOp)
	}

	// <hostId>/<botId> and raw layout key references.
	code, _, stderr = invoke(t, env, "", "layout", "move", "hst_2/bot_dup1", "--folder", "root", "--before", "Rhea")
	if code != 0 {
		t.Fatalf("move host/bot ref: %q", stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["key"] != "hst_2:bot_dup1" || op["placement"].(map[string]any)["ref"] != "hst_1:bot_rhea" {
		t.Fatalf("host ref op = %+v", op)
	}
	code, _, stderr = invoke(t, env, "", "layout", "move", "group:hst_1:grp_team", "--folder", "root", "--last")
	if code != 0 {
		t.Fatalf("move key ref: %q", stderr)
	}

	// Ambiguous display name lists candidates and requires a specific reference.
	code, _, stderr = invoke(t, env, "", "layout", "move", "Twin", "--folder", "root")
	if code != 1 || !strings.Contains(stderr, "multiple bots or group chats match") ||
		!strings.Contains(stderr, "hst_2/bot_dup1") || !strings.Contains(stderr, "hst_3/bot_dup2") ||
		!strings.Contains(stderr, "Twin") {
		t.Fatalf("ambiguous ref: code=%d stderr=%q", code, stderr)
	}
	// Ref must be inside the target container.
	code, _, stderr = invoke(t, env, "", "layout", "move", "Rex", "--folder", "iCode Product", "--after", "Rhea")
	if code != 1 || !strings.Contains(stderr, "not in folder") {
		t.Fatalf("bad folder ref: code=%d stderr=%q", code, stderr)
	}
	// Self placement rejected.
	code, _, stderr = invoke(t, env, "", "layout", "move", "Rex", "--folder", "iCode Product", "--before", "Rex")
	if code != 2 || !strings.Contains(stderr, "relative to itself") {
		t.Fatalf("self placement: code=%d stderr=%q", code, stderr)
	}
	// Missing folder, unknown item, conflicting placement flags.
	code, _, stderr = invoke(t, env, "", "layout", "move", "Rex", "--folder", "Missing")
	if code != 1 || !strings.Contains(stderr, "folder not found") {
		t.Fatalf("missing folder: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "move", "Nobody", "--folder", "root")
	if code != 1 || !strings.Contains(stderr, "not found") {
		t.Fatalf("missing item: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "move", "Rex", "--folder", "root", "--first", "--last")
	if code != 2 {
		t.Fatalf("conflicting placements: code=%d stderr=%q", code, stderr)
	}
}

func TestCLILayoutFolderCommands(t *testing.T) {
	fake, env, closeServer := newFakeLayoutEnv(t)
	defer closeServer()

	code, stdout, stderr := invoke(t, env, "", "layout", "folder", "create", "Platform", "--icon", "🛠️")
	if code != 0 || !strings.Contains(stdout, "Created folder") {
		t.Fatalf("folder create: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op := lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "create_folder" || op["name"] != "Platform" || op["icon"] != "🛠️" {
		t.Fatalf("create op = %+v", op)
	}
	code, _, stderr = invoke(t, env, "", "layout", "folder", "create", "Plain", "--icon", "default")
	if code != 0 {
		t.Fatalf("folder create default icon: %q", stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if _, present := op["icon"]; present {
		t.Fatalf("default icon should be omitted: %+v", op)
	}
	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "create", "Platform", "--json")
	if code != 0 {
		t.Fatalf("folder create json: %q", stderr)
	}
	var decoded cliLayoutView
	if err := json.Unmarshal([]byte(stdout), &decoded); err != nil {
		t.Fatalf("create json invalid: %v", err)
	}

	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "rename", "icode PRODUCT", "Product Core")
	if code != 0 || !strings.Contains(stdout, "Renamed folder") {
		t.Fatalf("folder rename: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "rename_folder" || op["folderId"] != "fld_prod" || op["name"] != "Product Core" {
		t.Fatalf("rename op = %+v", op)
	}

	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "icon", "iCode Product", "🧪")
	if code != 0 || !strings.Contains(stdout, "Updated icon") {
		t.Fatalf("folder icon: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "set_folder_icon" || op["icon"] != "🧪" {
		t.Fatalf("icon op = %+v", op)
	}
	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "icon", "iCode Product", "default")
	if code != 0 || !strings.Contains(stdout, "Cleared icon") {
		t.Fatalf("folder icon clear: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if icon, present := op["icon"]; !present || icon != "" {
		t.Fatalf("clear icon op = %+v", op)
	}
	code, _, stderr = invoke(t, env, "", "layout", "folder", "icon", "iCode Product")
	if code != 2 {
		t.Fatalf("folder icon missing value: code=%d stderr=%q", code, stderr)
	}

	// Folder move relative to a folder slot and a root row.
	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "move", "iCode Product", "--after", "Rhea")
	if code != 0 || !strings.Contains(stdout, "Moved folder") {
		t.Fatalf("folder move: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "move_folder" || op["folderId"] != "fld_prod" ||
		op["placement"].(map[string]any)["ref"] != "hst_1:bot_rhea" {
		t.Fatalf("folder move op = %+v", op)
	}
	code, _, stderr = invoke(t, env, "", "layout", "folder", "move", "iCode Product", "--before", "folder:iCode Product")
	if code != 2 || !strings.Contains(stderr, "relative to itself") {
		t.Fatalf("folder self move: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "folder", "move", "iCode Product", "--folder", "root")
	if code != 2 || !strings.Contains(stderr, "does not take --folder") {
		t.Fatalf("folder move --folder: code=%d stderr=%q", code, stderr)
	}

	code, stdout, stderr = invoke(t, env, "", "layout", "folder", "delete", "iCode Product")
	if code != 0 || !strings.Contains(stdout, "Deleted folder") || !strings.Contains(stdout, "2 member(s)") {
		t.Fatalf("folder delete: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	op = lastPostedOp(t, fake.posts[len(fake.posts)-1])
	if op["type"] != "delete_folder" || op["folderId"] != "fld_prod" {
		t.Fatalf("delete op = %+v", op)
	}
}

func TestCLILayoutConflictsPermissionsAndErrors(t *testing.T) {
	fake, env, closeServer := newFakeLayoutEnv(t)
	defer closeServer()
	fake.conflictOnce = true
	code, stdout, stderr := invoke(t, env, "", "layout", "move", "Rex", "--folder", "iCode Product", "--last")
	if code != 0 || !strings.Contains(stdout, "revision 5") {
		t.Fatalf("conflict retry: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	if fake.gets != 2 || len(fake.posts) != 1 {
		t.Fatalf("conflict retry counts: gets=%d posts=%d", fake.gets, len(fake.posts))
	}
	if base := fake.posts[0]["baseRevision"].(float64); base != 4 {
		t.Fatalf("retried baseRevision = %v, want 4", base)
	}

	fake2, env2, close2 := newFakeLayoutEnv(t)
	defer close2()
	fake2.forbidden = true
	code, stdout, stderr = invoke(t, env2, "", "layout", "move", "Rex", "--folder", "iCode Product")
	if code != 1 || stdout != "" || !strings.Contains(stderr, "permission denied") {
		t.Fatalf("forbidden: code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}
	if strings.Contains(stderr, "localStorage") || strings.Contains(stderr, "api.db") {
		t.Fatalf("permission error leaked storage details: %q", stderr)
	}
	code, _, stderr = invoke(t, env2, "", "layout", "show")
	if code != 1 || !strings.Contains(stderr, "permission denied") {
		t.Fatalf("forbidden show: code=%d stderr=%q", code, stderr)
	}

	// Missing token / unknown commands / unknown options exit codes.
	code, _, stderr = invoke(t, func(string) string { return "" }, "", "layout", "show")
	if code != 1 || !strings.Contains(stderr, "ICODE_BOT_TOKEN") {
		t.Fatalf("missing token: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "bogus")
	if code != 2 || !strings.Contains(stderr, "unknown layout command") {
		t.Fatalf("unknown command: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "show", "--bogus")
	if code != 2 || !strings.Contains(stderr, "unknown option") {
		t.Fatalf("unknown option: code=%d stderr=%q", code, stderr)
	}
	code, _, stderr = invoke(t, env, "", "layout", "move")
	if code != 2 {
		t.Fatalf("missing move args: code=%d stderr=%q", code, stderr)
	}
}
