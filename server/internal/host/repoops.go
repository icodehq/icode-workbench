package host

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func toWorkspaceIdentity(input *protocol.RepoIdentityInput) *workspace.IdentityInput {
	if input == nil {
		return nil
	}
	return &workspace.IdentityInput{Name: input.Name, Email: input.Email}
}

func (a *Agent) handleRepoInit(_ context.Context, params json.RawMessage) (any, error) {
	var request protocol.RepoInitParams
	if err := protocol.Decode(params, &request); err != nil ||
		!protocol.ValidStreamID(request.StreamID) || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid repository initialization request")
	}
	repo, err := a.backend.PrepareRepository(context.Background(), workspace.PreparationRequest{
		Path: request.Path, Name: request.Name, DefaultBranch: request.DefaultBranch,
		Identity: toWorkspaceIdentity(request.Identity),
	})
	if err != nil {
		return nil, hostRPCError(err)
	}
	op, err := a.ops.add(request.StreamID, "init", repo.ID)
	if err != nil {
		return nil, err
	}
	a.startPreparationMonitor(op)
	snapshot := toWireRepo(repo)
	return protocol.RepoOperationAccepted{
		StreamID: request.StreamID, Repository: &snapshot,
	}, nil
}

func (a *Agent) handleRepoRetry(_ context.Context, params json.RawMessage) (any, error) {
	var request protocol.RepoRetryParams
	if err := protocol.Decode(params, &request); err != nil ||
		!protocol.ValidStreamID(request.StreamID) || request.RepoID == "" {
		return nil, protocol.InvalidParamsError("invalid preparation retry request")
	}
	repo, err := a.backend.RetryPreparation(context.Background(), request.RepoID,
		toWorkspaceIdentity(request.Identity))
	if err != nil {
		return nil, hostRPCError(err)
	}
	op, err := a.ops.add(request.StreamID, "retry", repo.ID)
	if err != nil {
		return nil, err
	}
	a.startPreparationMonitor(op)
	snapshot := toWireRepo(repo)
	return protocol.RepoOperationAccepted{
		StreamID: request.StreamID, Repository: &snapshot,
	}, nil
}

func toWorkspaceCloneAuth(input *protocol.RepoCloneAuth) *workspace.CloneAuth {
	if input == nil {
		return nil
	}
	return &workspace.CloneAuth{
		Kind: input.Kind, Username: input.Username,
		Password: []byte(input.Password), AttemptID: input.AttemptID,
	}
}

func (a *Agent) handleRepoClone(_ context.Context, params json.RawMessage) (any, error) {
	var request protocol.RepoCloneParams
	if err := protocol.Decode(params, &request); err != nil ||
		!protocol.ValidStreamID(request.StreamID) ||
		request.URL == "" || request.Parent == "" || request.Name == "" {
		return nil, protocol.InvalidParamsError("invalid clone request")
	}
	op, err := a.ops.add(request.StreamID, "clone", "")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.ops.setCancel(request.StreamID, cancel)
	go a.runClone(ctx, op, request)
	return protocol.RepoOperationAccepted{StreamID: request.StreamID}, nil
}

func (a *Agent) runClone(ctx context.Context, op *repoOperation, request protocol.RepoCloneParams) {
	report := func(progress workspace.CloneProgress) {
		if ctx.Err() != nil {
			return
		}
		update := &protocol.RepoProgress{
			Phase: progress.Phase, Percent: progress.Percent, Detail: progress.Detail,
			ObjectsDone: progress.ObjectsDone, ObjectsTotal: progress.ObjectsTotal,
		}
		a.ops.setProgress(op.streamID, update)
		a.sendRepoStream(op.streamID, protocol.StreamRepoProgress, update)
	}
	result, err := a.backend.CloneRepository(ctx, workspace.CloneRequest{
		OperationID: op.streamID, URL: request.URL, Parent: request.Parent,
		Name: request.Name, Auth: toWorkspaceCloneAuth(request.Auth),
	}, report)
	destination := result.Destination
	if destination == "" {
		destination = filepath.Join(request.Parent, request.Name)
	}
	if err != nil {
		cleanup := cloneCleanup(destination)
		if ctx.Err() != nil || errors.Is(err, context.Canceled) {
			a.finishClone(op, protocol.RepoOperationStatus{
				StreamID: op.streamID, Operation: "clone", State: "cancelled",
				Destination: destination, Cleanup: cleanup,
			}, protocol.StreamRepoCancelled)
			return
		}
		a.finishClone(op, protocol.RepoOperationStatus{
			StreamID: op.streamID, Operation: "clone", State: "failed",
			Destination: destination, Cleanup: cleanup, Error: cloneOperationError(err),
		}, protocol.StreamRepoFailed)
		return
	}
	status := protocol.RepoOperationStatus{
		StreamID: op.streamID, Operation: "clone", State: "done",
		Destination: result.Destination, Unborn: result.Unborn,
		Initialized: !result.Unborn, Cleanup: "not-needed",
	}
	if result.Repository != nil {
		snapshot := toWireRepo(*result.Repository)
		status.Repository = &snapshot
		status.Path = snapshot.Path
	}
	if result.Credential != nil {
		status.Credential = &protocol.RepoCredentialOutcome{
			Used: result.Credential.Used, Persistence: result.Credential.Persistence,
		}
	}
	a.finishClone(op, status, protocol.StreamRepoDone)
}

func cloneOperationError(err error) *protocol.RepoOperationError {
	var rpc *protocol.RPCError
	if errors.As(hostRPCError(err), &rpc) {
		code := protocol.ErrInternal
		if rpc.Data != nil && rpc.Data.Code != "" {
			code = rpc.Data.Code
		}
		return &protocol.RepoOperationError{Code: code, Message: rpc.Message}
	}
	return &protocol.RepoOperationError{Code: protocol.ErrInternal, Message: err.Error()}
}

func cloneCleanup(destination string) string {
	if destination == "" {
		return "not-needed"
	}
	if _, err := os.Stat(destination); errors.Is(err, os.ErrNotExist) {
		return "removed"
	}
	return "failed"
}

func (a *Agent) finishClone(op *repoOperation, status protocol.RepoOperationStatus, streamType string) {
	if !a.ops.finish(op.streamID, &status) {
		return
	}
	a.sendRepoStream(op.streamID, streamType, status)
}

func (a *Agent) handleRepoOperationStatus(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.RepoOperationStatusParams
	if err := protocol.Decode(params, &request); err != nil || request.StreamID == "" {
		return nil, protocol.InvalidParamsError("invalid operation status request")
	}
	op, ok := a.ops.get(request.StreamID)
	if !ok {
		return nil, protocol.Errorf(protocol.ErrOperationNotFound, "operation not found")
	}
	if op.status != nil {
		return *op.status, nil
	}
	if op.operation == "clone" {
		return protocol.RepoOperationStatus{
			StreamID: op.streamID, Operation: "clone", State: repoOperationRunning,
			Progress: a.ops.progressFor(op.streamID),
		}, nil
	}
	repo, err := a.backend.PreparationStatus(ctx, op.repoID)
	if err != nil {
		status := failedOperationStatus(op, "operation_unavailable", err.Error())
		a.finishOperation(op, status)
		return status, nil
	}
	status := a.preparationStatus(op, repo)
	if status.State != repoOperationRunning {
		a.finishOperation(op, status)
	}
	return status, nil
}

func (a *Agent) startPreparationMonitor(op *repoOperation) {
	events, unsubscribe, err := a.backend.SubscribePreparation(op.repoID)
	if err != nil {
		status := failedOperationStatus(op, "operation_unavailable", err.Error())
		a.finishOperation(op, status)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.ops.setCancel(op.streamID, cancel)
	go func() {
		defer unsubscribe()
		defer cancel()
		// If the worker finished before the subscription, no channel close will
		// arrive; the durable status is authoritative.
		if repo, statusErr := a.backend.PreparationStatus(context.Background(), op.repoID); statusErr == nil {
			if repo.Preparation == nil || repo.Preparation.State != "preparing" {
				a.completePreparation(op)
				return
			}
		}
		for {
			select {
			case <-ctx.Done():
				return
			case progress, ok := <-events:
				if !ok {
					a.completePreparation(op)
					return
				}
				if progress.State == "preparing" {
					update := &protocol.RepoProgress{
						Phase: progress.Phase, Detail: progress.Detail,
					}
					a.ops.setProgress(op.streamID, update)
					a.sendRepoStream(op.streamID, protocol.StreamRepoProgress, update)
					continue
				}
				a.completePreparation(op)
				return
			}
		}
	}()
}

func (a *Agent) completePreparation(op *repoOperation) {
	repo, err := a.backend.PreparationStatus(context.Background(), op.repoID)
	if err != nil {
		a.finishOperation(op, failedOperationStatus(op, "operation_unavailable", err.Error()))
		return
	}
	status := a.preparationStatus(op, repo)
	if status.State == repoOperationRunning {
		return
	}
	a.finishOperation(op, status)
}

func (a *Agent) preparationStatus(op *repoOperation, repo workspace.Repository) protocol.RepoOperationStatus {
	snapshot := toWireRepo(repo)
	status := protocol.RepoOperationStatus{
		StreamID: op.streamID, Operation: op.operation, State: repoOperationRunning,
		Repository: &snapshot, Path: repo.Path,
		Progress: a.ops.progressFor(op.streamID),
	}
	if repo.Preparation == nil || repo.Preparation.State == "ready" {
		status.State = repoOperationDone
		status.Initialized = true
		return status
	}
	if repo.Preparation.State == "failed" {
		code := repo.Preparation.ErrorCode
		if code == "" {
			code = protocol.ErrGitCommitFailed
		}
		status.State = repoOperationFailed
		status.Error = &protocol.RepoOperationError{
			Code: code, Message: repo.Preparation.Error,
		}
	}
	return status
}

func failedOperationStatus(op *repoOperation, code, message string) protocol.RepoOperationStatus {
	return protocol.RepoOperationStatus{
		StreamID: op.streamID, Operation: op.operation, State: repoOperationFailed,
		Error: &protocol.RepoOperationError{Code: code, Message: message},
	}
}

func (a *Agent) finishOperation(op *repoOperation, status protocol.RepoOperationStatus) {
	if !a.ops.finish(op.streamID, &status) {
		return
	}
	streamType := protocol.StreamRepoFailed
	if status.State == repoOperationDone {
		streamType = protocol.StreamRepoDone
	}
	a.sendRepoStream(op.streamID, streamType, status)
}

func (a *Agent) sendRepoStream(streamID, streamType string, payload any) {
	conn := a.currentConn()
	if conn == nil {
		return
	}
	_ = conn.SendStream(context.Background(), streamID, streamType, payload)
}
