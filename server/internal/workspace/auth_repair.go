package workspace

import (
	"context"
	"os"
	"path/filepath"
)

// RepairRepoAuth rewrites absolute helper/key paths in repository-local config
// after a repository move or a host restart. Missing scoped files are ignored.
func (s *Service) RepairRepoAuth(ctx context.Context) {
	repos, err := s.store.Repositories().List(ctx)
	if err != nil {
		return
	}
	for _, repo := range repos {
		engineRepo, err := s.git.OpenRepository(ctx, repo.Path)
		if err != nil {
			continue
		}
		commonDir := engineRepo.CommonDir()
		helper := filepath.Join(commonDir, "icode", "credential", "helper.sh")
		if info, err := os.Stat(helper); err == nil && info.Mode().IsRegular() {
			const key = "credential.helper"
			_ = s.git.ConfigUnsetAllLocal(ctx, repo.Path, key)
			_ = s.git.ConfigAddLocal(ctx, repo.Path, key, "")
			_ = s.git.ConfigAddLocal(ctx, repo.Path, key, "!sh "+shellQuoteValue(helper))
			_ = s.git.ConfigSetLocal(ctx, repo.Path, "credential.useHttpPath", "true")
		}
		sshDir := filepath.Join(commonDir, "icode", "ssh")
		if _, err := os.Stat(filepath.Join(sshDir, "known_hosts")); err == nil {
			if command, err := s.sshCommand(sshDir); err == nil {
				_ = s.git.ConfigSetLocal(ctx, repo.Path, "core.sshCommand", command)
			}
		}
	}
}
