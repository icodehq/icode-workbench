package workspace

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/cloneauth"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// CloneAuth is a transient authentication input for one clone attempt.
type CloneAuth struct {
	Kind      string
	Username  string
	Password  []byte
	AttemptID string
}

// CloneRequest describes a clone into an existing parent folder.
type CloneRequest struct {
	OperationID string
	URL         string
	Parent      string
	Name        string
	Auth        *CloneAuth
}

// CloneProgress mirrors Git's clone progress for the transport layer.
type CloneProgress struct {
	Phase        string
	Percent      *int
	Detail       string
	ObjectsDone  *int
	ObjectsTotal *int
}

// CredentialOutcome reports whether a clone used a credential that could be
// saved, and whether it has already been persisted.
type CredentialOutcome struct {
	Used        bool
	Persistence string
}

// CloneResult is a cloned checkout, registered when it has a commit.
type CloneResult struct {
	Repository  *Repository
	Destination string
	Unborn      bool
	Credential  *CredentialOutcome
}

// CloneRepository clones into parent/name and registers a committed checkout.
// An empty remote is returned as Unborn so the caller can run the adoption
// flow (identity + background first commit).
func (s *Service) CloneRepository(
	ctx context.Context,
	req CloneRequest,
	progress func(CloneProgress),
) (CloneResult, error) {
	if ctx == nil {
		return CloneResult{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	var options gitx.NetworkOptions
	var attempt *cloneauth.Attempt
	credentialUsed := false
	if req.Auth != nil {
		switch req.Auth.Kind {
		case "https":
			bundle, err := cloneauth.NewAttempt(s.opts.DataDir, cloneauth.Credential{
				URL: req.URL, Username: req.Auth.Username, Password: req.Auth.Password,
			})
			if err != nil {
				return CloneResult{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
			}
			attempt = bundle
			options = bundle.Options()
			preflightCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			err = s.git.LsRemote(preflightCtx, req.URL, options)
			cancel()
			if err != nil {
				_ = bundle.Dispose()
				zeroBytes(req.Auth.Password)
				return CloneResult{}, mapCloneError(err)
			}
			credentialUsed = true
		case "ssh":
			sshOptions, err := s.sshCloneOptions(req.Auth.AttemptID)
			if err != nil {
				return CloneResult{}, err
			}
			options = sshOptions
		default:
			return CloneResult{}, fmt.Errorf("%w: unknown authentication kind", ErrInvalidRequest)
		}
	}
	if attempt != nil {
		defer attempt.Dispose()
	}
	report := func(value gitx.Progress) {
		if progress == nil {
			return
		}
		progress(CloneProgress{
			Phase: value.Phase, Percent: value.Percent, Detail: value.Detail,
			ObjectsDone: value.ObjectsDone, ObjectsTotal: value.ObjectsTotal,
		})
	}
	cloned, err := s.git.Clone(ctx, gitx.CloneInput{
		URL: req.URL, Parent: req.Parent, Name: req.Name, Options: options,
	}, report)
	if err != nil {
		if req.Auth != nil {
			zeroBytes(req.Auth.Password)
		}
		return CloneResult{}, mapCloneError(err)
	}
	destination := cloned.Destination
	if req.Auth != nil && req.Auth.Kind == "ssh" && cloned.Repository != nil {
		if err := s.relocateSSH(req.Auth.AttemptID,
			cloned.Repository.CommonDir(), destination); err != nil {
			return CloneResult{Destination: destination}, err
		}
	}
	head, err := cloned.Worktree.Head(ctx)
	if err != nil {
		return CloneResult{Destination: destination}, mapRepoOpenError(err)
	}
	var credential *CredentialOutcome
	if credentialUsed {
		s.rememberCredential(req.OperationID, req.URL, req.Auth.Username,
			append([]byte(nil), req.Auth.Password...))
		zeroBytes(req.Auth.Password)
		credential = &CredentialOutcome{Used: true, Persistence: "save-available"}
	}
	if head.Unborn || head.OID == "" {
		return CloneResult{Destination: destination, Unborn: true, Credential: credential}, nil
	}
	repo, err := s.AddRepository(ctx, AddRepositoryRequest{
		Path: destination, Name: req.Name,
	})
	if err != nil {
		if errors.Is(err, ErrRepoExists) {
			if existing, getErr := s.store.Repositories().GetByPathKey(
				ctx, hostdata.PathKey(destination)); getErr == nil {
				view := repositoryView(existing)
				return CloneResult{Repository: &view, Destination: destination}, nil
			}
		}
		return CloneResult{Destination: destination}, err
	}
	return CloneResult{Repository: &repo, Destination: destination, Credential: credential}, nil
}

func zeroBytes(value []byte) {
	for i := range value {
		value[i] = 0
	}
}

func mapCloneError(err error) error {
	switch {
	case errors.Is(err, gitx.ErrAuth):
		return fmt.Errorf("%w: %v", ErrCloneAuthRequired, err)
	case errors.Is(err, gitx.ErrProxy):
		return fmt.Errorf("%w: %v", ErrCloneNetwork, err)
	case errors.Is(err, gitx.ErrNetwork):
		return fmt.Errorf("%w: %v", ErrCloneNetwork, err)
	case errors.Is(err, gitx.ErrGitUnavailable), errors.Is(err, gitx.ErrUnsupportedGit):
		return fmt.Errorf("%w: %v", ErrGitUnavailable, err)
	case errors.Is(err, gitx.ErrCloneDestinationExists):
		return fmt.Errorf("%w: %v", ErrCloneDestinationExists, err)
	case errors.Is(err, gitx.ErrCloneInvalidName):
		return fmt.Errorf("%w: %v", ErrCloneInvalidName, err)
	default:
		return err
	}
}
