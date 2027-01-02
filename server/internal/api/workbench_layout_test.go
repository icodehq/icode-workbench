package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func testLayout(folders []WorkbenchFolder, root []string) WorkbenchLayout {
	return WorkbenchLayout{Version: 1, Folders: folders, Root: root}
}

func testFolder(id, name string, keys ...string) WorkbenchFolder {
	return WorkbenchFolder{ID: id, Name: name, Keys: keys}
}

func testFixID() func() string {
	next := 0
	return func() string {
		next++
		return fmt.Sprintf("fld_test%d", next)
	}
}

func mustParseLayout(t *testing.T, raw string) WorkbenchLayout {
	t.Helper()
	layout, err := parseWorkbenchLayout([]byte(raw))
	if err != nil {
		t.Fatalf("parse layout: %v", err)
	}
	return layout
}

func TestWorkbenchLayoutValidationAndFoldedIgnored(t *testing.T) {
	valid := mustParseLayout(t, `{
		"version": 1,
		"folders": [
			{"id":"f1","name":"Release","icon":"🚀","folded":true,"keys":["h1:bot_a","group:h1:grp_1"]},
			{"id":"f2","name":"Ops","folded":"not-a-bool","keys":[]}
		],
		"root": ["folder:f1","h1:bot_b","folder:f2","h9_offline:bot_x"]
	}`)
	if len(valid.Folders) != 2 || valid.Folders[0].Icon != "🚀" {
		t.Fatalf("parsed layout = %+v", valid)
	}
	data, err := json.Marshal(valid)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "folded") {
		t.Fatalf("server layout leaked folded: %s", data)
	}
	if !strings.Contains(string(data), "h9_offline:bot_x") {
		t.Fatalf("unknown key dropped: %s", data)
	}

	invalid := []string{
		`null`,
		`{}`,
		`{"version":2,"folders":[],"root":[]}`,
		`{"version":1,"folders":{},"root":[]}`,
		`{"version":1,"folders":[],"root":{}}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":[]},{"id":"f1","name":"B","keys":[]}],"root":["folder:f1"]}`,
		`{"version":1,"folders":[{"id":"","name":"A","keys":[]}],"root":["folder:"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"   ","keys":[]}],"root":["folder:f1"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"Team","keys":[]},{"id":"f2","name":" ｔｅａｍ ","keys":[]}],"root":["folder:f1","folder:f2"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":["x","x"]}],"root":["folder:f1"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":["x"]},{"id":"f2","name":"B","keys":["x"]}],"root":["folder:f1","folder:f2"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":["folder:f2"]}],"root":["folder:f1"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":["x"]}],"root":["folder:f1","x"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":[]}],"root":["folder:f1","folder:f1"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":[]}],"root":["folder:missing"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":[]}],"root":[]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","keys":[]}],"root":["folder:f1",""]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A","icon":42,"keys":[]}],"root":["folder:f1"]}`,
		`{"version":1,"folders":[{"id":"f1","name":"A"}],"root":["folder:f1"]}`,
	}
	for _, raw := range invalid {
		if _, err := parseWorkbenchLayout([]byte(raw)); err == nil {
			t.Fatalf("expected invalid layout: %s", raw)
		}
	}
}

func TestWorkbenchLayoutOpSemantics(t *testing.T) {
	base := testLayout([]WorkbenchFolder{
		{ID: "f1", Name: "Product", Icon: "🚀", Keys: []string{"h1:bot_rex", "group:h1:grp_team"}},
		testFolder("f2", "Ops", "h1:bot_ops"),
	}, []string{"folder:f1", "h1:bot_mia", "folder:f2", "h1:bot_last"})
	newID := testFixID()

	// Move an unplaced key into a folder at first/last/before/after.
	out, err := applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_new",
		Target:    &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "f1"},
		Placement: &workbenchLayoutPlacement{Kind: "first"},
	}, newID)
	if err != nil || !out.Changed || out.Layout.Folders[0].Keys[0] != "h1:bot_new" {
		t.Fatalf("move unplaced into folder first: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_new",
		Target:    &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "f1"},
		Placement: &workbenchLayoutPlacement{Kind: "after", Ref: "h1:bot_rex"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Folders[0].Keys, ",") != "h1:bot_rex,h1:bot_new,group:h1:grp_team" {
		t.Fatalf("move unplaced after ref: %+v err=%v", out, err)
	}
	// Move an unplaced key to root last/before/first.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_new",
		Target:    &workbenchLayoutMoveTarget{Kind: "root"},
		Placement: &workbenchLayoutPlacement{Kind: "last"},
	}, newID)
	if err != nil || out.Layout.Root[len(out.Layout.Root)-1] != "h1:bot_new" {
		t.Fatalf("move unplaced to root last: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_new",
		Target:    &workbenchLayoutMoveTarget{Kind: "root"},
		Placement: &workbenchLayoutPlacement{Kind: "before", Ref: "folder:f2"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Root, ",") != "folder:f1,h1:bot_mia,h1:bot_new,folder:f2,h1:bot_last" {
		t.Fatalf("move unplaced root before: %+v err=%v", out, err)
	}
	// Move out of folder to root after a row; move between folders.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_rex",
		Target:    &workbenchLayoutMoveTarget{Kind: "root"},
		Placement: &workbenchLayoutPlacement{Kind: "after", Ref: "h1:bot_mia"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Root, ",") != "folder:f1,h1:bot_mia,h1:bot_rex,folder:f2,h1:bot_last" ||
		strings.Join(out.Layout.Folders[0].Keys, ",") != "group:h1:grp_team" {
		t.Fatalf("move out to root: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_rex",
		Target:    &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "f2"},
		Placement: &workbenchLayoutPlacement{Kind: "last"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Folders[1].Keys, ",") != "h1:bot_ops,h1:bot_rex" ||
		len(out.Layout.Folders[0].Keys) != 1 {
		t.Fatalf("move between folders: %+v err=%v", out, err)
	}
	// Reorder within folder before/after.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "group:h1:grp_team",
		Target:    &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "f1"},
		Placement: &workbenchLayoutPlacement{Kind: "before", Ref: "h1:bot_rex"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Folders[0].Keys, ",") != "group:h1:grp_team,h1:bot_rex" {
		t.Fatalf("reorder in folder: %+v err=%v", out, err)
	}
	// No-op move keeps Changed false.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_key", Key: "h1:bot_last",
		Target:    &workbenchLayoutMoveTarget{Kind: "root"},
		Placement: &workbenchLayoutPlacement{Kind: "last"},
	}, newID)
	if err != nil || out.Changed {
		t.Fatalf("no-op move changed: %+v err=%v", out, err)
	}
	// Errors: folder slot key, missing ref, missing folder.
	for _, op := range []workbenchLayoutOp{
		{Type: "move_key", Key: "folder:f1", Target: &workbenchLayoutMoveTarget{Kind: "root"}},
		{Type: "move_key", Key: "h1:bot_rex", Target: &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "missing"}},
		{Type: "move_key", Key: "h1:bot_rex", Target: &workbenchLayoutMoveTarget{Kind: "folder", FolderID: "f1"}, Placement: &workbenchLayoutPlacement{Kind: "after", Ref: "nope"}},
		{Type: "move_key", Key: "h1:bot_rex", Target: &workbenchLayoutMoveTarget{Kind: "root"}, Placement: &workbenchLayoutPlacement{Kind: "before", Ref: "nope"}},
	} {
		if _, err := applyWorkbenchLayoutOp(base, op, newID); err == nil {
			t.Fatalf("expected error for %+v", op)
		}
	}

	// move_folder before/after/first/last.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_folder", FolderID: "f2",
		Placement: &workbenchLayoutPlacement{Kind: "before", Ref: "folder:f1"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Root, ",") != "folder:f2,folder:f1,h1:bot_mia,h1:bot_last" {
		t.Fatalf("move folder before: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_folder", FolderID: "f1",
		Placement: &workbenchLayoutPlacement{Kind: "after", Ref: "h1:bot_last"},
	}, newID)
	if err != nil || strings.Join(out.Layout.Root, ",") != "h1:bot_mia,folder:f2,h1:bot_last,folder:f1" {
		t.Fatalf("move folder after: %+v err=%v", out, err)
	}
	if _, err := applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "move_folder", FolderID: "f1",
		Placement: &workbenchLayoutPlacement{Kind: "after", Ref: "folder:f1"},
	}, newID); err == nil {
		t.Fatal("expected self-reference error")
	}

	// create_folder: trims name, keeps icon, moves requested root keys, APPENDS slot.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "create_folder", Name: "  New Folder  ", Icon: strPtr("📁"),
		Keys: &[]string{"h1:bot_mia", "h1:bot_new"},
	}, newID)
	if err != nil || !out.Changed || out.CreatedFolderID != "fld_test1" {
		t.Fatalf("create folder: %+v err=%v", out, err)
	}
	if out.Layout.Folders[2].Name != "New Folder" || out.Layout.Folders[2].Icon != "📁" ||
		strings.Join(out.Layout.Folders[2].Keys, ",") != "h1:bot_mia,h1:bot_new" ||
		strings.Join(out.Layout.Root, ",") != "folder:f1,folder:f2,h1:bot_last,folder:fld_test1" {
		t.Fatalf("created folder layout = %+v", out.Layout)
	}
	for _, op := range []workbenchLayoutOp{
		{Type: "create_folder", Name: "product"},
		{Type: "create_folder", Name: "ｐｒｏｄｕｃｔ"},
		{Type: "create_folder", Name: "Steal", Keys: &[]string{"h1:bot_rex"}},
		{Type: "create_folder", Name: "Bad", Keys: &[]string{"folder:f1"}},
		{Type: "create_folder", Name: ""},
	} {
		if _, err := applyWorkbenchLayoutOp(base, op, newID); err == nil {
			t.Fatalf("expected create_folder error for %+v", op)
		}
	}

	// rename_folder: trims, rejects normalized duplicates and empty.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "rename_folder", FolderID: "f2", Name: "  Platform  ",
	}, newID)
	if err != nil || out.Layout.Folders[1].Name != "Platform" {
		t.Fatalf("rename folder: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{Type: "rename_folder", FolderID: "f2", Name: "Ops"}, newID)
	if err != nil || out.Changed {
		t.Fatalf("rename to same name: %+v err=%v", out, err)
	}
	for _, op := range []workbenchLayoutOp{
		{Type: "rename_folder", FolderID: "f2", Name: " product "},
		{Type: "rename_folder", FolderID: "f2", Name: "  "},
		{Type: "rename_folder", FolderID: "missing", Name: "X"},
	} {
		if _, err := applyWorkbenchLayoutOp(base, op, newID); err == nil {
			t.Fatalf("expected rename error for %+v", op)
		}
	}

	// set_folder_icon: set and clear.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{Type: "set_folder_icon", FolderID: "f2", Icon: strPtr("🛠️")}, newID)
	if err != nil || out.Layout.Folders[1].Icon != "🛠️" {
		t.Fatalf("set icon: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{Type: "set_folder_icon", FolderID: "f1", Icon: strPtr("")}, newID)
	if err != nil || out.Layout.Folders[0].Icon != "" || !out.Changed {
		t.Fatalf("clear icon: %+v err=%v", out, err)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{Type: "set_folder_icon", FolderID: "f2"}, newID)
	if err != nil || out.Changed {
		t.Fatalf("clearing unset icon changed: %+v err=%v", out, err)
	}

	// delete_folder: members expand in place, keeping order; no bot/room removed.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{Type: "delete_folder", FolderID: "f1"}, newID)
	if err != nil || !out.Changed {
		t.Fatalf("delete folder: %+v err=%v", out, err)
	}
	if strings.Join(out.Layout.Root, ",") != "h1:bot_rex,group:h1:grp_team,h1:bot_mia,folder:f2,h1:bot_last" {
		t.Fatalf("deleted root = %v", out.Layout.Root)
	}
	if len(out.Layout.Folders) != 1 || out.Layout.Folders[0].ID != "f2" {
		t.Fatalf("deleted folders = %+v", out.Layout.Folders)
	}

	// set_folder_members: adds from root (removing from root), removes appended to
	// root in previous order, keeps passed order.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "set_folder_members", FolderID: "f2",
		Keys: &[]string{"h1:bot_last", "h1:bot_ops", "h1:bot_new"},
	}, newID)
	if err != nil {
		t.Fatalf("set members: %v", err)
	}
	if strings.Join(out.Layout.Folders[1].Keys, ",") != "h1:bot_last,h1:bot_ops,h1:bot_new" {
		t.Fatalf("members = %v", out.Layout.Folders[1].Keys)
	}
	if strings.Join(out.Layout.Root, ",") != "folder:f1,h1:bot_mia,folder:f2" {
		t.Fatalf("root after set members = %v", out.Layout.Root)
	}
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "set_folder_members", FolderID: "f1", Keys: &[]string{"group:h1:grp_team"},
	}, newID)
	if err != nil {
		t.Fatalf("remove member: %v", err)
	}
	if strings.Join(out.Layout.Folders[0].Keys, ",") != "group:h1:grp_team" ||
		strings.Join(out.Layout.Root, ",") != "folder:f1,h1:bot_mia,folder:f2,h1:bot_last,h1:bot_rex" {
		t.Fatalf("remove member layout = %+v", out.Layout)
	}
	// Sanitizes like the desktop pure function: keys in other folders and
	// duplicate/empty keys are skipped rather than stealing members.
	out, err = applyWorkbenchLayoutOp(base, workbenchLayoutOp{
		Type: "set_folder_members", FolderID: "f1",
		Keys: &[]string{"h1:bot_ops", "h1:bot_new", "h1:bot_new", "", "folder:f2"},
	}, newID)
	if err != nil {
		t.Fatalf("set members sanitize: %v", err)
	}
	if strings.Join(out.Layout.Folders[0].Keys, ",") != "h1:bot_new" ||
		strings.Join(out.Layout.Folders[1].Keys, ",") != "h1:bot_ops" {
		t.Fatalf("sanitized members = %+v", out.Layout.Folders)
	}
}

func strPtr(value string) *string { return &value }

func decodeLayoutResponse(t *testing.T, body []byte) (WorkbenchLayout, int64) {
	t.Helper()
	var response struct {
		Layout   WorkbenchLayout `json:"layout"`
		Revision int64           `json:"revision"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode layout response: %v (%s)", err, body)
	}
	return response.Layout, response.Revision
}

func TestWorkbenchLayoutOwnerAPIRevisionSeedAndIdempotency(t *testing.T) {
	_, server, _ := newTestServer(t)

	status, body := adminDo(t, server, http.MethodGet, "/v1/workbench/layout", nil)
	if status != http.StatusOK {
		t.Fatalf("get layout: %d %s", status, body)
	}
	layout, revision := decodeLayoutResponse(t, body)
	if revision != 0 || len(layout.Folders) != 0 || len(layout.Root) != 0 {
		t.Fatalf("fresh layout = %+v rev %d", layout, revision)
	}

	seed := map[string]any{
		"layout": map[string]any{
			"version": 1,
			"folders": []map[string]any{{
				"id": "fld_seed", "name": "Team", "folded": true, "icon": "🚀",
				"keys": []string{"h1:bot_seed"},
			}},
			"root": []string{"folder:fld_seed", "h_offline:bot_x", "h1:bot_a"},
		},
	}
	status, body = adminDo(t, server, http.MethodPut, "/v1/workbench/layout", seed)
	if status != http.StatusOK {
		t.Fatalf("seed layout: %d %s", status, body)
	}
	layout, revision = decodeLayoutResponse(t, body)
	if revision != 1 || layout.Folders[0].ID != "fld_seed" || strings.Contains(string(body), "folded") {
		t.Fatalf("seeded layout = %+v rev=%d body=%s", layout, revision, body)
	}

	// Existing layout cannot be overwritten without baseRevision.
	status, body = adminDo(t, server, http.MethodPut, "/v1/workbench/layout", seed)
	if status != http.StatusConflict || !strings.Contains(string(body), `"revision":1`) {
		t.Fatalf("seed without baseRevision: %d %s", status, body)
	}
	// Matching baseRevision allows a replacement seed.
	seed["baseRevision"] = 1
	status, body = adminDo(t, server, http.MethodPut, "/v1/workbench/layout", seed)
	if status != http.StatusOK {
		t.Fatalf("reseed with baseRevision: %d %s", status, body)
	}
	_, revision = decodeLayoutResponse(t, body)
	if revision != 2 {
		t.Fatalf("reseed revision = %d", revision)
	}

	// Op with stale baseRevision returns 409 + current layout/revision.
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 1,
		"op":           map[string]any{"type": "create_folder", "name": "Stale"},
	})
	if status != http.StatusConflict {
		t.Fatalf("stale baseRevision: %d %s", status, body)
	}
	var conflict struct {
		Error    map[string]any  `json:"error"`
		Layout   WorkbenchLayout `json:"layout"`
		Revision int64           `json:"revision"`
	}
	if err := json.Unmarshal(body, &conflict); err != nil || conflict.Revision != 2 ||
		conflict.Layout.Folders[0].ID != "fld_seed" || conflict.Error["code"] != "layout_conflict" {
		t.Fatalf("conflict body = %s err=%v", body, err)
	}
	if details, ok := conflict.Error["details"].(map[string]any); !ok ||
		details["revision"] != float64(2) {
		t.Fatalf("conflict details missing layout/revision: %s", body)
	}

	// Create folder with opId; retrying the same op with the old baseRevision
	// replays idempotently without creating a duplicate.
	createOp := map[string]any{
		"type": "create_folder", "name": "Product",
		"keys": []string{"h1:bot_a"},
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 2, "opId": "op-create-1", "op": createOp,
	})
	if status != http.StatusOK {
		t.Fatalf("create folder op: %d %s", status, body)
	}
	layout, revision = decodeLayoutResponse(t, body)
	if revision != 3 || len(layout.Folders) != 2 || layout.Folders[1].Name != "Product" {
		t.Fatalf("after create = %+v rev %d", layout, revision)
	}
	createdID := layout.Folders[1].ID
	if !strings.HasPrefix(createdID, "fld_") || strings.Join(layout.Folders[1].Keys, ",") != "h1:bot_a" ||
		strings.Join(layout.Root, ",") != "folder:fld_seed,h_offline:bot_x,folder:"+createdID {
		t.Fatalf("created folder = %+v root=%v", layout.Folders[1], layout.Root)
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 2, "opId": "op-create-1", "op": createOp,
	})
	if status != http.StatusOK {
		t.Fatalf("replay create op: %d %s", status, body)
	}
	layout, revision = decodeLayoutResponse(t, body)
	if revision != 3 || len(layout.Folders) != 2 {
		t.Fatalf("replayed create created duplicate: %+v rev=%d", layout, revision)
	}

	// Stealing a folder member via create is rejected.
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 3,
		"op":           map[string]any{"type": "create_folder", "name": "Steal", "keys": []string{"h1:bot_a"}},
	})
	if status != http.StatusBadRequest {
		t.Fatalf("steal member create: %d %s", status, body)
	}

	// Invalid baseRevision field/number and unknown op type.
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"op": map[string]any{"type": "create_folder", "name": "NoBase"},
	})
	if status != http.StatusBadRequest {
		t.Fatalf("missing baseRevision: %d %s", status, body)
	}
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 3, "op": map[string]any{"type": "explode"},
	})
	if status != http.StatusBadRequest {
		t.Fatalf("unknown op: %d %s", status, body)
	}

	// Unknown keys survive unchanged through operations.
	status, body = adminDo(t, server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 3,
		"op": map[string]any{
			"type": "move_folder", "folderId": createdID,
			"placement": map[string]any{"kind": "first"},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("move folder: %d %s", status, body)
	}
	layout, revision = decodeLayoutResponse(t, body)
	if revision != 4 || layout.Root[0] != "folder:"+createdID || !strings.Contains(strings.Join(layout.Root, ","), "h_offline:bot_x") {
		t.Fatalf("unknown key lost: %+v rev=%d", layout, revision)
	}
}

func TestWorkbenchLayoutBotPermissionsCrossHostResolutionAndAudit(t *testing.T) {
	env := newGroupTestEnv(t)
	host1 := env.enrollHost(t, "Laptop",
		testGroupBot("bot_super", "Supervisor", "Coordinator"),
		testGroupBot("bot_rex", "Rex", "Builder"),
	)
	host2 := env.enrollHost(t, "Workstation",
		testGroupBot("bot_mia", "Mia", "Reviewer"),
		testGroupBot("bot_rhea", "Rhea", "Designer"),
	)
	adminDo(t, env.server, http.MethodPatch, "/v1/hosts/"+host1.hostID, map[string]any{"name": "Laptop"})
	adminDo(t, env.server, http.MethodPatch, "/v1/hosts/"+host2.hostID, map[string]any{"name": "Workstation"})
	setBotManage(t, host1, "bot_super", true, 5, 1)
	superToken := mintBotCLIToken(t, env, host1.hostID, "bot_super")
	regularToken := mintBotCLIToken(t, env, host1.hostID, "bot_rex")

	// Unauthenticated and regular bots are rejected on both layout routes.
	status, body := botCLIHTTP(t, env.server, "", http.MethodGet, "/v1/bot/workbench/layout", nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("no token layout get: %d %s", status, body)
	}
	for _, token := range []string{regularToken} {
		status, body = botCLIHTTP(t, env.server, token, http.MethodGet, "/v1/bot/workbench/layout", nil)
		if status != http.StatusForbidden || !strings.Contains(string(body), "permission denied") {
			t.Fatalf("regular layout get: %d %s", status, body)
		}
		status, body = botCLIHTTP(t, env.server, token, http.MethodPost, "/v1/bot/workbench/layout/ops", map[string]any{
			"baseRevision": 0, "op": map[string]any{"type": "create_folder", "name": "Nope"},
		})
		if status != http.StatusForbidden || !strings.Contains(string(body), "permission denied") {
			t.Fatalf("regular layout op: %d %s", status, body)
		}
	}

	room := env.createRoom(t, host1.hostID, "iCode Team", map[string]string{
		"hostId": host1.hostID, "botId": "bot_rex",
	})
	roomKey := "group:" + host1.hostID + ":" + room.ID

	// Supervisor sees all online hosts' bots and rooms with host names, plus known unplaced keys.
	status, body = botCLIHTTP(t, env.server, superToken, http.MethodGet, "/v1/bot/workbench/layout", nil)
	if status != http.StatusOK {
		t.Fatalf("supervisor layout get: %d %s", status, body)
	}
	var view workbenchLayoutView
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatal(err)
	}
	if view.Revision != 0 || len(view.Items) != 5 {
		t.Fatalf("view = %+v", view)
	}
	itemByKey := map[string]workbenchLayoutResolvedItem{}
	for _, item := range view.Items {
		itemByKey[item.Key] = item
	}
	roomItem := itemByKey[roomKey]
	if roomItem.Kind != "group" || roomItem.Name != "iCode Team" || roomItem.HostName != "Laptop" ||
		roomItem.GroupID != room.ID || roomItem.HostOnline != true {
		t.Fatalf("room resolution = %+v", roomItem)
	}
	if !containsString(view.Unplaced, roomKey) {
		t.Fatalf("unplaced missing room: %v", view.Unplaced)
	}
	rex := itemByKey[host1.hostID+":bot_rex"]
	if rex.Name != "Rex" || rex.HostName != "Laptop" || rex.Kind != "bot" || !rex.HostOnline {
		t.Fatalf("rex resolution = %+v", rex)
	}
	miaKey := host2.hostID + ":bot_mia"
	if itemByKey[miaKey].Name != "Mia" || itemByKey[miaKey].HostName != "Workstation" {
		t.Fatalf("mia resolution = %+v", itemByKey[miaKey])
	}
	if !containsString(view.Unplaced, host1.hostID+":bot_rex") || !containsString(view.Unplaced, miaKey) {
		t.Fatalf("unplaced = %v", view.Unplaced)
	}

	// Supervisor on host1 moves a bot from host2 and creates a folder spanning both hosts.
	status, body = botCLIHTTP(t, env.server, superToken, http.MethodPost, "/v1/bot/workbench/layout/ops", map[string]any{
		"baseRevision": 0,
		"op": map[string]any{
			"type": "create_folder", "name": "iCode Product",
			"keys": []string{host1.hostID + ":bot_rex", miaKey},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("supervisor create folder: %d %s", status, body)
	}
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatal(err)
	}
	if view.Revision != 1 || view.Layout.Folders[0].Name != "iCode Product" ||
		len(view.Unplaced) != 3 {
		t.Fatalf("after create view = %+v", view)
	}
	folderID := view.Layout.Folders[0].ID
	// Move host2 group/room-like key and host1 key inside the folder using layout keys.
	status, body = botCLIHTTP(t, env.server, superToken, http.MethodPost, "/v1/bot/workbench/layout/ops", map[string]any{
		"baseRevision": 1,
		"op": map[string]any{
			"type": "move_key", "key": host2.hostID + ":bot_rhea",
			"target":    map[string]any{"kind": "folder", "folderId": folderID},
			"placement": map[string]any{"kind": "last"},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("supervisor move cross-host key: %d %s", status, body)
	}
	// Another host's bot key (offline/unknown) is accepted and retained.
	status, body = botCLIHTTP(t, env.server, superToken, http.MethodPost, "/v1/bot/workbench/layout/ops", map[string]any{
		"baseRevision": 2,
		"op": map[string]any{
			"type": "move_key", "key": "hst_offline:bot_ghost",
			"target":    map[string]any{"kind": "root"},
			"placement": map[string]any{"kind": "last"},
		},
	})
	if status != http.StatusOK {
		t.Fatalf("supervisor move unknown key: %d %s", status, body)
	}
	var after workbenchLayoutView
	if err := json.Unmarshal(body, &after); err != nil {
		t.Fatal(err)
	}
	if after.Revision != 3 || !containsString(after.Layout.Root, "hst_offline:bot_ghost") {
		t.Fatalf("after unknown key = %+v", after)
	}

	// Bot audit entries are recorded with layout actions and target metadata.
	entries := fetchAudit(t, env, host1.hostID, "bot_super")
	actions := make(map[string]testAuditEntry)
	for _, entry := range entries {
		actions[entry.Action] = entry
	}
	createEntry, ok := actions["workbench.layout.folder_create"]
	if !ok || createEntry.Detail == nil {
		t.Fatalf("missing folder_create audit: %+v", entries)
	}
	var detail map[string]any
	if err := json.Unmarshal(createEntry.Detail, &detail); err != nil || detail["name"] != "iCode Product" {
		t.Fatalf("folder_create detail = %s err=%v", createEntry.Detail, err)
	}
	moveEntry, ok := actions["workbench.layout.move_key"]
	if !ok {
		t.Fatalf("missing move_key audit: %+v", entries)
	}
	var moveDetail map[string]any
	if err := json.Unmarshal(moveEntry.Detail, &moveDetail); err != nil || moveDetail["key"] == nil {
		t.Fatalf("move_key detail = %s err=%v", moveEntry.Detail, err)
	}
	// Target bot audit sees the cross-host key movement.
	targetEntries := fetchAudit(t, env, host2.hostID, "bot_rhea")
	if len(targetEntries) == 0 || targetEntries[0].Action != "workbench.layout.move_key" ||
		targetEntries[0].ActorBotID != "bot_super" {
		t.Fatalf("target bot audit = %+v", targetEntries)
	}

	// Layout ops cannot create/change bots or rooms: an op for an unknown bot key
	// only records the display key and leaves host bots untouched.
	host2.mu.Lock()
	botCount := len(host2.bots)
	host2.mu.Unlock()
	if botCount != 2 {
		t.Fatalf("host2 bots changed: %d", botCount)
	}
}

func containsString(list []string, want string) bool {
	for _, entry := range list {
		if entry == want {
			return true
		}
	}
	return false
}

func TestWorkbenchLayoutEventOnHub(t *testing.T) {
	env := newGroupTestEnv(t)
	sub, unsubscribe := env.app.groups.hub.subscribe(8)
	defer unsubscribe()
	status, body := adminDo(t, env.server, http.MethodPost, "/v1/workbench/layout/ops", map[string]any{
		"baseRevision": 0,
		"op":           map[string]any{"type": "create_folder", "name": "Events"},
	})
	if status != http.StatusOK {
		t.Fatalf("create folder: %d %s", status, body)
	}
	env.app.groups.hub.flush()
	select {
	case frame := <-sub:
		if !strings.Contains(string(frame), "workbench.layout.changed") {
			t.Fatalf("unexpected frame: %s", frame)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for layout event")
	}
}

func TestWorkbenchLayoutStoreRoundTrip(t *testing.T) {
	app, _, _ := newTestServer(t)
	ctx := context.Background()
	record, exists, err := app.store.getWorkbenchLayout(ctx, workbenchLayoutOwnerID)
	if err != nil || exists || record.Revision != 0 {
		t.Fatalf("fresh record = %+v exists=%v err=%v", record, exists, err)
	}
	layout := testLayout([]WorkbenchFolder{testFolder("f1", "Ops", "h1:bot_a")}, []string{"folder:f1"})
	seeded, changed, err := app.store.seedWorkbenchLayout(ctx, workbenchLayoutOwnerID, nil, layout, time.Unix(10, 0).UTC())
	if err != nil || !changed || seeded.Revision != 1 {
		t.Fatalf("seeded = %+v changed=%v err=%v", seeded, changed, err)
	}
	got, exists, err := app.store.getWorkbenchLayout(ctx, workbenchLayoutOwnerID)
	if err != nil || !exists || got.Revision != 1 || got.Layout.Folders[0].Name != "Ops" {
		t.Fatalf("round trip = %+v exists=%v err=%v", got, exists, err)
	}
}
