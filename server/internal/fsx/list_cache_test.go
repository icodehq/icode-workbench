package fsx

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestListPageRevisionAndInvalidation(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "a.txt", "a")
	mustWrite(t, root, "b.txt", "bb")
	mustWrite(t, root, "c.txt", "ccc")
	pageOptions := ListOptions{Limit: 1, IncludeIgnored: true, IncludeDotfiles: true}
	first, err := workspace.ListPage(ctx, "", pageOptions)
	if err != nil || first.Revision == "" || len(first.Entries) != 1 || first.Total != 3 {
		t.Fatalf("first page = %+v, %v", first, err)
	}
	second, err := workspace.ListPage(ctx, "", ListOptions{
		Limit: 1, Offset: 1, IncludeIgnored: true, IncludeDotfiles: true,
		Revision: first.Revision,
	})
	if err != nil || second.Stale || second.Revision != first.Revision ||
		len(second.Entries) != 1 || second.Entries[0].Name != "b.txt" {
		t.Fatalf("second page = %+v, %v", second, err)
	}
	if _, err := workspace.Create(ctx, "d.txt", KindFile); err != nil {
		t.Fatalf("Create: %v", err)
	}
	stale, err := workspace.ListPage(ctx, "", ListOptions{
		Limit: 2, Offset: 1, IncludeIgnored: true, IncludeDotfiles: true,
		Revision: first.Revision,
	})
	if err != nil || !stale.Stale || stale.Revision == first.Revision ||
		len(stale.Entries) == 0 || stale.Entries[0].Name != "a.txt" || stale.Total != 4 {
		t.Fatalf("stale page = %+v, %v", stale, err)
	}
	// Visibility and sort variants keep separate snapshots.
	hidden, err := workspace.ListPage(ctx, "", ListOptions{
		Limit: 10, IncludeIgnored: true, IncludeDotfiles: false,
	})
	if err != nil || hidden.Total != 4 {
		t.Fatalf("hidden dotfiles page = %+v, %v", hidden, err)
	}
	byType, err := workspace.ListPage(ctx, "", ListOptions{
		Limit: 10, Sort: "type", Direction: "desc",
		IncludeIgnored: true, IncludeDotfiles: true,
	})
	if err != nil || len(byType.Entries) != 4 {
		t.Fatalf("type sort page = %+v, %v", byType, err)
	}
}

func TestListPageNameSortReadsFreshPageMetadata(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "a.txt", "one")
	first, err := workspace.ListPage(ctx, "", ListOptions{})
	if err != nil || len(first.Entries) != 1 || first.Entries[0].Size == nil || *first.Entries[0].Size != 3 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	// Content changes do not change the directory mtime; the cached name-sort
	// snapshot intentionally carries no metadata and restats the returned page.
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("longer"), 0o644); err != nil {
		t.Fatal(err)
	}
	second, err := workspace.ListPage(ctx, "", ListOptions{})
	if err != nil || len(second.Entries) != 1 || second.Entries[0].Size == nil || *second.Entries[0].Size != 6 {
		t.Fatalf("second = %+v, %v", second, err)
	}
	if second.Revision != first.Revision {
		t.Fatalf("revision changed on content-only edit: %q -> %q", first.Revision, second.Revision)
	}
}

func TestListPageModifiedSortAndLocalInvalidate(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "old.txt", "a")
	time.Sleep(10 * time.Millisecond)
	mustWrite(t, root, "new.txt", "bb")
	opts := ListOptions{Sort: "modified", Direction: "desc"}
	first, err := workspace.ListPage(ctx, "", opts)
	if err != nil || len(first.Entries) != 2 || first.Entries[0].Name != "new.txt" ||
		first.Entries[0].ModifiedAtMillis == nil {
		t.Fatalf("modified page = %+v, %v", first, err)
	}
	// Invalidate path also drops modified-sort ancestors.
	workspace.Invalidate("new.txt")
	second, err := workspace.ListPage(ctx, "", opts)
	if err != nil || second.Revision == first.Revision || len(second.Entries) != 2 {
		t.Fatalf("post-invalidate page = %+v, %v", second, err)
	}
}

func TestListCacheLRUAndTTL(t *testing.T) {
	cache := newListCache(20*time.Millisecond, 2)
	now := time.Now()
	key := func(dir string) listCacheKey { return listCacheKey{dir: dir, sort: "name", direction: "asc"} }
	cache.put(key("a"), []Entry{{Name: "a"}}, 1, now)
	cache.put(key("b"), []Entry{{Name: "b"}}, 1, now)
	cache.put(key("c"), []Entry{{Name: "c"}}, 1, now)
	if cache.get(key("a"), 1, now) != nil {
		t.Fatal("oldest entry was not evicted")
	}
	if cache.get(key("c"), 1, now) == nil {
		t.Fatal("newest entry missing")
	}
	if cache.get(key("c"), 2, now) != nil {
		t.Fatal("directory mtime change did not invalidate")
	}
	fresh := cache.get(key("b"), 1, now)
	if fresh == nil {
		t.Fatal("entry missing before ttl")
	}
	if cache.get(key("b"), 1, now.Add(30*time.Millisecond)) != nil {
		t.Fatal("entry survived ttl")
	}
}

func TestListPageRefreshesAfterGitignoreWrite(t *testing.T) {
	workspace, _ := newTestWorkspace(t, Options{
		Ignore: IgnoreConfig{RespectGitignore: true},
	})
	ctx := context.Background()
	if _, err := workspace.Write(ctx, ".gitignore", []byte("secret.log\n"), WriteOptions{}); err != nil {
		t.Fatalf("write .gitignore: %v", err)
	}
	if _, err := workspace.Write(ctx, "secret.log", []byte("x"), WriteOptions{}); err != nil {
		t.Fatalf("write secret.log: %v", err)
	}
	opts := ListOptions{IncludeDotfiles: true}
	hidden, err := workspace.ListPage(ctx, "", opts)
	if err != nil || len(hidden.Entries) != 1 || hidden.Entries[0].Name != ".gitignore" {
		t.Fatalf("hidden listing = %+v, %v", hidden, err)
	}
	if _, err := workspace.Write(ctx, ".gitignore", []byte("# cleared\n"), WriteOptions{}); err != nil {
		t.Fatalf("rewrite .gitignore: %v", err)
	}
	shown, err := workspace.ListPage(ctx, "", opts)
	if err != nil || len(shown.Entries) != 2 {
		t.Fatalf("listing after .gitignore edit = %+v, %v", shown, err)
	}
}

func TestListPageOmitMetadata(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{})
	ctx := context.Background()
	mustWrite(t, root, "a.txt", "hello")
	withMeta, err := workspace.ListPage(ctx, "", ListOptions{})
	if err != nil || len(withMeta.Entries) != 1 || withMeta.Entries[0].Size == nil ||
		withMeta.Entries[0].ModifiedAtMillis == nil {
		t.Fatalf("with metadata = %+v, %v", withMeta, err)
	}
	without, err := workspace.ListPage(ctx, "", ListOptions{OmitMetadata: true})
	if err != nil || len(without.Entries) != 1 || without.Entries[0].Size != nil ||
		without.Entries[0].ModifiedAtMillis != nil || without.Entries[0].Name != "a.txt" {
		t.Fatalf("without metadata = %+v, %v", without, err)
	}
}

func TestListCacheChangeLog(t *testing.T) {
	workspace, _ := newTestWorkspace(t, Options{})
	cursor := workspace.ListCacheCursor()
	workspace.Invalidate("src/main.go", "docs/a.md")
	paths, reset, current := workspace.ListCacheChangesSince(cursor)
	if reset || current == cursor || len(paths) != 2 ||
		paths[0] != "src/main.go" || paths[1] != "docs/a.md" {
		t.Fatalf("changes = %v reset=%v current=%d", paths, reset, current)
	}
	paths, reset, _ = workspace.ListCacheChangesSince(current)
	if reset || len(paths) != 0 {
		t.Fatalf("no-op changes = %v reset=%v", paths, reset)
	}
	workspace.clearListingCache()
	if _, reset, _ := workspace.ListCacheChangesSince(current); !reset {
		t.Fatal("clear did not reset the change log")
	}
	cursor = workspace.ListCacheCursor()
	workspace.Invalidate("x.txt")
	if paths, reset, _ := workspace.ListCacheChangesSince(cursor); reset || len(paths) != 1 || paths[0] != "x.txt" {
		t.Fatalf("post-clear changes = %v reset=%v", paths, reset)
	}
	cursor = workspace.ListCacheCursor()
	for index := 0; index < maxListChangeLog+1; index++ {
		workspace.Invalidate("overflow.txt")
	}
	if _, reset, _ := workspace.ListCacheChangesSince(cursor); !reset {
		t.Fatal("overflow did not reset old cursors")
	}
	recent := workspace.ListCacheCursor()
	workspace.Invalidate("after.txt")
	if paths, reset, _ := workspace.ListCacheChangesSince(recent); reset || len(paths) != 1 ||
		paths[0] != "after.txt" {
		t.Fatalf("recent changes after overflow = %v reset=%v", paths, reset)
	}
}
