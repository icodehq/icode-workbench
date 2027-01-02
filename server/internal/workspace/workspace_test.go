package workspace

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

var testNow = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

func requireGit(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
}

func testEnv(t *testing.T) []string {
	t.Helper()
	home := t.TempDir()
	overrides := map[string]string{
		"HOME":                home,
		"USERPROFILE":         home,
		"GIT_CONFIG_NOSYSTEM": "1",
		"GIT_AUTHOR_NAME":     "iCode Test",
		"GIT_AUTHOR_EMAIL":    "test@icode.invalid",
		"GIT_COMMITTER_NAME":  "iCode Test",
		"GIT_COMMITTER_EMAIL": "test@icode.invalid",
		"GIT_AUTHOR_DATE":     "2020-01-01T00:00:00Z",
		"GIT_COMMITTER_DATE":  "2020-01-01T00:00:00Z",
		"GIT_TERMINAL_PROMPT": "0",
		"TZ":                  "UTC",
	}
	out := make([]string, 0, len(os.Environ())+len(overrides))
	for _, entry := range os.Environ() {
		name, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		skip := false
		for key := range overrides {
			if strings.EqualFold(name, key) {
				skip = true
				break
			}
		}
		if !skip {
			out = append(out, entry)
		}
	}
	for key, value := range overrides {
		out = append(out, key+"="+value)
	}
	return out
}

func gitCommand(t *testing.T, dir string, args ...string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = testEnv(t)
	return cmd
}

func gitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := gitCommand(t, dir, args...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func initRepo(t *testing.T) string {
	t.Helper()
	requireGit(t)
	dir := t.TempDir()
	gitRun(t, dir, "init")
	gitRun(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")
	gitRun(t, dir, "config", "user.name", "iCode Test")
	gitRun(t, dir, "config", "user.email", "test@icode.invalid")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, dir, "add", "-A")
	gitRun(t, dir, "commit", "-m", "initial")
	return dir
}

func headOID(t *testing.T, dir string) string {
	t.Helper()
	return gitRun(t, dir, "rev-parse", "HEAD")
}

func newTestService(t *testing.T) (*Service, *hostdata.Store) {
	t.Helper()
	requireGit(t)
	dir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner, err := execx.NewLocal(execx.Options{BaseEnv: testEnv(t)})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := gitx.New(runner, gitx.Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{
		DataDir: dir, Store: store, Engine: engine,
		Now: func() time.Time { return testNow },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	return service, store
}

func TestAddRepositoryCreatesPrimaryWorktree(t *testing.T) {
	service, store := newTestService(t)
	repoPath := initRepo(t)
	oid := headOID(t, repoPath)

	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatalf("AddRepository: %v", err)
	}
	if view.Path != repoPath || view.DefaultBranch != "main" || view.Name != filepath.Base(repoPath) || !view.Available {
		t.Fatalf("repository = %+v", view)
	}
	if view.ID == "" || view.ID[:5] != "repo_" {
		t.Fatalf("repository ID = %q", view.ID)
	}
	primary, err := store.Worktrees().ListByRepo(context.Background(), view.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(primary) != 1 {
		t.Fatalf("worktrees = %+v", primary)
	}
	got := primary[0]
	if got.Kind != hostdata.WorktreeKindPrimary || got.State != hostdata.WorktreeStateReady ||
		got.Path != repoPath || got.Branch != "main" || got.BaseRef != "main" ||
		got.BaseOID != oid || got.ID[:3] != "wt_" {
		t.Fatalf("primary = %+v", got)
	}

	list, err := service.ListRepositories(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != view.ID || !list[0].Available {
		t.Fatalf("repositories = %+v", list)
	}
	if _, err := service.GetRepository(context.Background(), view.ID); err != nil {
		t.Fatal(err)
	}

	renamed, err := service.UpdateRepository(context.Background(), view.ID, UpdateRepositoryRequest{Name: stringPtr("renamed")})
	if err != nil {
		t.Fatal(err)
	}
	if renamed.Name != "renamed" {
		t.Fatalf("renamed = %+v", renamed)
	}
}

func TestAddRepositoryRejectsDuplicateAndInvalid(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	if _, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath}); !errors.Is(err, ErrRepoExists) {
		t.Fatalf("duplicate AddRepository = %v, want ErrRepoExists", err)
	}
	if _, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: "relative"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("relative path = %v, want ErrInvalidRequest", err)
	}
	if _, err := service.UpdateRepository(context.Background(), "repo_missing", UpdateRepositoryRequest{Name: stringPtr("x")}); !errors.Is(err, ErrRepoNotFound) {
		t.Fatalf("missing repository = %v, want ErrRepoNotFound", err)
	}
}

func TestAddRepositoryRejectsBareUnbornAndDetached(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()

	bare := t.TempDir()
	gitRun(t, bare, "init", "--bare")
	if _, err := service.AddRepository(ctx, AddRepositoryRequest{Path: bare}); !errors.Is(err, ErrRepoBare) {
		t.Fatalf("bare AddRepository = %v, want ErrRepoBare", err)
	}

	unborn := t.TempDir()
	gitRun(t, unborn, "init")
	if _, err := service.AddRepository(ctx, AddRepositoryRequest{Path: unborn}); !errors.Is(err, ErrRepoEmpty) {
		t.Fatalf("unborn AddRepository = %v, want ErrRepoEmpty", err)
	}

	detached := initRepo(t)
	gitRun(t, detached, "checkout", "--detach", "HEAD")
	if _, err := service.AddRepository(ctx, AddRepositoryRequest{Path: detached}); !errors.Is(err, ErrRepoDetached) {
		t.Fatalf("detached without branch = %v, want ErrRepoDetached", err)
	}
	view, err := service.AddRepository(ctx, AddRepositoryRequest{Path: detached, DefaultBranch: "main"})
	if err != nil {
		t.Fatalf("detached with branch: %v", err)
	}
	worktrees, err := service.ListWorktrees(ctx, view.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(worktrees) != 1 || worktrees[0].State != hostdata.WorktreeStateInconsistent || worktrees[0].Branch != "" {
		t.Fatalf("detached primary = %+v", worktrees)
	}
	if _, err := service.ResolveForSession(ctx, worktrees[0].ID); !errors.Is(err, ErrWorktreeNotReady) {
		t.Fatalf("ResolveForSession on detached = %v, want ErrWorktreeNotReady", err)
	}
}

func TestAddRepositoryRejectsLinkedWorktree(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	linked := filepath.Join(t.TempDir(), "linked")
	gitRun(t, repoPath, "worktree", "add", "-b", "linked", linked)
	if _, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: linked}); !errors.Is(err, ErrRepoNotPrimary) {
		t.Fatalf("linked AddRepository = %v, want ErrRepoNotPrimary", err)
	}
}

func TestListBranches(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	gitRun(t, repoPath, "branch", "feature")
	branches, err := service.ListBranches(context.Background(), view.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	var head string
	for _, branch := range branches {
		names = append(names, branch.Name)
		if branch.Head {
			head = branch.Name
		}
	}
	if !contains(names, "main") || !contains(names, "feature") {
		t.Fatalf("branches = %v", names)
	}
	if head != "main" {
		t.Fatalf("head = %q, want main", head)
	}
}

func TestListBranchesIncludesRemotes(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	view, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	originParent := t.TempDir()
	gitRun(t, originParent, "init", "--bare", "origin.git")
	origin := filepath.Join(originParent, "origin.git")
	gitRun(t, repoPath, "remote", "add", "origin", origin)
	gitRun(t, repoPath, "push", "origin", "main")
	gitRun(t, origin, "symbolic-ref", "HEAD", "refs/heads/main")
	gitRun(t, repoPath, "fetch", "origin")

	local, err := service.ListBranches(context.Background(), view.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, branch := range local {
		if !branch.Local {
			t.Fatalf("local list contained remote branch %+v", branch)
		}
	}
	all, err := service.ListBranches(context.Background(), view.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	var mainLocal, originMain bool
	for _, branch := range all {
		if branch.FullName == "refs/heads/main" && branch.Local {
			mainLocal = true
		}
		if branch.FullName == "refs/remotes/origin/main" && !branch.Local {
			originMain = true
		}
		if strings.HasSuffix(branch.FullName, "/HEAD") {
			t.Fatalf("symbolic remote HEAD listed: %+v", branch)
		}
	}
	if !mainLocal || !originMain {
		t.Fatalf("branches = %+v", all)
	}
}

func TestResolveForSessionAndAvailability(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repoPath := initRepo(t)
	view, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	worktrees, err := service.ListWorktrees(ctx, view.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v, %v", worktrees, err)
	}
	target, err := service.ResolveForSession(ctx, worktrees[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if target.ID != worktrees[0].ID || target.Path != repoPath {
		t.Fatalf("target = %+v", target)
	}
	if err := os.RemoveAll(repoPath); err != nil {
		t.Fatal(err)
	}
	if _, err := service.ResolveForSession(ctx, worktrees[0].ID); !errors.Is(err, ErrWorktreeMissing) {
		t.Fatalf("ResolveForSession missing = %v, want ErrWorktreeMissing", err)
	}
	got, err := service.GetRepository(ctx, view.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Available || got.Problem == "" {
		t.Fatalf("repository after removal = %+v", got)
	}
}

func TestResolveSessionDirectory(t *testing.T) {
	service, _ := newTestService(t)
	ctx := context.Background()
	repoPath := initRepo(t)
	view, err := service.AddRepository(ctx, AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	worktrees, err := service.ListWorktrees(ctx, view.ID)
	if err != nil || len(worktrees) != 1 {
		t.Fatalf("worktrees = %+v, %v", worktrees, err)
	}
	worktreeID := worktrees[0].ID
	nested := filepath.Join(repoPath, "src", "ui")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	root, err := service.ResolveSessionDirectory(ctx, worktreeID, "")
	if err != nil || root.WorktreeID != worktreeID || root.Relative != "" {
		t.Fatalf("root directory = %+v, %v", root, err)
	}
	rootInfo, rootErr := os.Stat(root.Path)
	repoInfo, repoErr := os.Stat(repoPath)
	if rootErr != nil || repoErr != nil || !os.SameFile(rootInfo, repoInfo) {
		t.Fatalf("root directory path = %q, want %q (%v, %v)", root.Path, repoPath, rootErr, repoErr)
	}
	dir, err := service.ResolveSessionDirectory(ctx, worktreeID, "src/ui")
	if err != nil || dir.WorktreeID != worktreeID || dir.Relative != "src/ui" {
		t.Fatalf("nested directory = %+v, %v", dir, err)
	}
	dirInfo, dirErr := os.Stat(dir.Path)
	nestedInfo, nestedErr := os.Stat(nested)
	if dirErr != nil || nestedErr != nil || !os.SameFile(dirInfo, nestedInfo) {
		t.Fatalf("nested directory path = %q, want %q (%v, %v)", dir.Path, nested, dirErr, nestedErr)
	}
	if _, err := service.ResolveSessionDirectory(ctx, worktreeID, "src/ui/../../outside"); err == nil {
		t.Fatal("traversal directory was accepted")
	}
	if err := os.WriteFile(filepath.Join(repoPath, "file.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.ResolveSessionDirectory(ctx, worktreeID, "file.txt"); err == nil {
		t.Fatal("file directory was accepted")
	}
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
