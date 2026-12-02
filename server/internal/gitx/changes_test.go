package gitx

import (
	"context"
	"testing"
)

func TestChanges(t *testing.T) {
	engine := newTestEngine(t)
	dir := initRepo(t)
	writeFile(t, dir, "keep.txt", "keep\n")
	writeFile(t, dir, "modify.txt", "old\n")
	base := commitAll(t, dir, "baseline")

	wt := openWorktree(t, engine, dir)
	ctx := context.Background()
	writeFile(t, dir, "modify.txt", "new\n")
	writeFile(t, dir, "added.txt", "added\n")
	writeFile(t, dir, "untracked dir/file.txt", "u\n")

	changes, err := wt.Changes(ctx, base)
	if err != nil {
		t.Fatalf("Changes: %v", err)
	}
	paths := make(map[string]ChangeFile)
	for _, file := range changes.Files {
		paths[file.Path] = file
	}
	if file, ok := paths["modify.txt"]; !ok || file.Area != AreaUnstaged || file.Status != ChangeModified {
		t.Fatalf("modify = %+v", file)
	}
	if file, ok := paths["added.txt"]; !ok || file.Area != AreaUntracked || file.Status != ChangeAdded {
		t.Fatalf("untracked file = %+v", file)
	}
	if file, ok := paths["untracked dir/file.txt"]; !ok || file.Area != AreaUntracked {
		t.Fatalf("untracked dir = %+v", file)
	}
	if changes.Truncated {
		t.Fatal("unexpected truncation")
	}
}

func TestChangeParsersRenames(t *testing.T) {
	raw := ":100644 100644 aaaa bbbb R100\x00old.txt\x00new.txt\x00"
	changes := parseRawZ(raw)
	if len(changes) != 1 || changes[0].path != "new.txt" || changes[0].oldPath != "old.txt" || changes[0].status != ChangeRenamed {
		t.Fatalf("raw = %+v", changes)
	}

	areas := parseStatusV1Z("R  new.txt\x00old.txt\x00")
	if areas["new.txt"] != AreaStaged {
		t.Fatalf("v1 areas = %+v", areas)
	}

	stats := parseNumstatZ("3\t1\t\x00old.txt\x00new.txt\x00")
	stat, ok := stats["new.txt"]
	if !ok || stat.additions == nil || *stat.additions != 3 || stat.deletions == nil || *stat.deletions != 1 {
		t.Fatalf("numstat = %+v", stats)
	}
}
