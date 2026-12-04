package workspace

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/cloneauth"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

const (
	pendingCredentialTTL  = 10 * time.Minute
	maxPendingCredentials = 8
)

type pendingCredential struct {
	URL      string
	Username string
	Password []byte
	Created  time.Time
}

// PersistCredentialRequest resolves a pending clone credential and applies the
// user's save/skip choice.
type PersistCredentialRequest struct {
	OperationID string
	RepoID      string
	Mode        string
	SSHURL      string
}

// PersistCredential saves or discards a credential produced by a completed
// clone. Only "store" and "skip" are implemented before the SSH slice.
func (s *Service) PersistCredential(ctx context.Context, req PersistCredentialRequest) (string, error) {
	switch req.Mode {
	case "skip":
		s.dropCredential(req.OperationID)
		return "skipped", nil
	case "store":
		credential, ok := s.takeCredential(req.OperationID)
		if !ok {
			return "", ErrCredentialExpired
		}
		defer zeroBytes(credential.Password)
		if req.RepoID == "" {
			return "", fmt.Errorf("%w: repository ID is required", ErrInvalidRequest)
		}
		repo, err := s.store.Repositories().Get(ctx, req.RepoID)
		if err != nil {
			if errors.Is(err, hostdata.ErrNotFound) {
				return "", repoNotFound(req.RepoID)
			}
			return "", err
		}
		if err := cloneauth.SaveCredential(ctx, s.git, repo.Path, cloneauth.Credential{
			URL: credential.URL, Username: credential.Username, Password: credential.Password,
		}); err != nil {
			return "", fmt.Errorf("%w: %v", ErrInvalidRequest, err)
		}
		return "stored", nil
	default:
		return "", fmt.Errorf("%w: unknown credential mode", ErrInvalidRequest)
	}
}

func (s *Service) rememberCredential(operationID, url, username string, password []byte) {
	if operationID == "" {
		return
	}
	now := s.now()
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	for key, value := range s.pending {
		if now.Sub(value.Created) > pendingCredentialTTL {
			zeroBytes(value.Password)
			delete(s.pending, key)
		}
	}
	if len(s.pending) >= maxPendingCredentials {
		var oldestKey string
		var oldest time.Time
		for key, value := range s.pending {
			if oldestKey == "" || value.Created.Before(oldest) {
				oldestKey, oldest = key, value.Created
			}
		}
		if oldestKey != "" {
			zeroBytes(s.pending[oldestKey].Password)
			delete(s.pending, oldestKey)
		}
	}
	s.pending[operationID] = pendingCredential{
		URL: url, Username: username, Password: password, Created: now,
	}
}

func (s *Service) takeCredential(operationID string) (pendingCredential, bool) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	value, ok := s.pending[operationID]
	if !ok {
		return pendingCredential{}, false
	}
	delete(s.pending, operationID)
	if s.now().Sub(value.Created) > pendingCredentialTTL {
		zeroBytes(value.Password)
		return pendingCredential{}, false
	}
	return value, true
}

func (s *Service) dropCredential(operationID string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	if value, ok := s.pending[operationID]; ok {
		zeroBytes(value.Password)
		delete(s.pending, operationID)
	}
}
