package workspace

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestPersistCredentialStoreAndSkip(t *testing.T) {
	service, _ := newTestService(t)
	repoPath := initRepo(t)
	repo, err := service.AddRepository(context.Background(), AddRepositoryRequest{Path: repoPath})
	if err != nil {
		t.Fatal(err)
	}
	service.rememberCredential("op_store", "https://example.com/org/repo.git", "alice", []byte("token"))
	status, err := service.PersistCredential(context.Background(), PersistCredentialRequest{
		OperationID: "op_store", RepoID: repo.ID, Mode: "store",
	})
	if err != nil {
		t.Fatal(err)
	}
	if status != "stored" {
		t.Fatalf("status = %q", status)
	}
	helpers, err := service.git.ConfigGetAllLocal(context.Background(), repoPath, "credential.helper")
	if err != nil {
		t.Fatal(err)
	}
	joined := filepath.ToSlash(strings.Join(helpers, "\n"))
	if !strings.Contains(joined, "icode/credential/helper.sh") {
		t.Fatalf("credential helpers = %q", helpers)
	}

	service.rememberCredential("op_skip", "https://example.com/org/repo.git", "alice", []byte("token"))
	status, err = service.PersistCredential(context.Background(), PersistCredentialRequest{
		OperationID: "op_skip", RepoID: repo.ID, Mode: "skip",
	})
	if err != nil {
		t.Fatal(err)
	}
	if status != "skipped" {
		t.Fatalf("skip status = %q", status)
	}
	if _, ok := service.takeCredential("op_skip"); ok {
		t.Fatal("skipped credential was retained")
	}
}
