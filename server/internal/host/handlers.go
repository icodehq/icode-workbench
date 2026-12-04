package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostfs"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

const (
	maxSessionList  = 1000
	maxBranchList   = 1000
	maxWorktreeList = 1000
)

func (a *Agent) handleRequest(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case protocol.MethodFSBrowse:
		var request protocol.FsBrowseParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid browse request")
		}
		if a.browser == nil {
			return nil, protocol.Errorf(protocol.ErrInternal, "directory browser is unavailable")
		}
		result, err := a.browser.Browse(ctx, request.Path, request.ShowHidden)
		if err != nil {
			return nil, hostRPCError(err)
		}
		entries := make([]protocol.FsEntry, 0, len(result.Entries))
		for _, entry := range result.Entries {
			entries = append(entries, protocol.FsEntry{
				Name: entry.Name, Path: entry.Path, HasGit: entry.HasGit,
			})
		}
		return protocol.FsBrowseResult{
			Path: result.Path, Parent: result.Parent, Home: result.Home,
			Entries: entries, Truncated: result.Truncated,
		}, nil
	case protocol.MethodRepoInit:
		return a.handleRepoInit(ctx, params)
	case protocol.MethodRepoClone:
		return a.handleRepoClone(ctx, params)
	case protocol.MethodRepoPreparationRetry:
		return a.handleRepoRetry(ctx, params)
	case protocol.MethodRepoOperationStatus:
		return a.handleRepoOperationStatus(ctx, params)
	case protocol.MethodRepoCredentialPersist:
		var request protocol.RepoCredentialPersistParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid credential persist request")
		}
		status, err := a.backend.PersistCredential(ctx, workspace.PersistCredentialRequest{
			OperationID: request.OperationID, RepoID: request.RepoID,
			Mode: request.Mode, SSHURL: request.SSHURL,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.RepoCredentialPersistResult{Status: status}, nil
	case protocol.MethodSSHStatus:
		var request protocol.SSHScopeParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid SSH status request")
		}
		status, err := a.backend.SSHStatus(ctx, request.RepoID, request.AttemptID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSSHStatus(status), nil
	case protocol.MethodSSHGenerate:
		var request protocol.SSHGenerateParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid SSH generate request")
		}
		result, err := a.backend.SSHGenerate(ctx, request.RepoID, request.AttemptID, request.Consent)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SSHGenerateResult{
			Status: result.Status, KeyPath: result.KeyPath, PublicKey: result.PublicKey,
		}, nil
	case protocol.MethodSSHTest:
		var request protocol.SSHTestParams
		if err := protocol.Decode(params, &request); err != nil || request.URL == "" {
			return nil, protocol.InvalidParamsError("invalid SSH test request")
		}
		result, err := a.backend.SSHTest(ctx, request.RepoID, request.AttemptID, request.URL)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSSHTest(result), nil
	case protocol.MethodSSHTrust:
		var request protocol.SSHTrustParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid SSH trust request")
		}
		result, err := a.backend.SSHTrust(ctx, request.RepoID, request.AttemptID,
			request.Host, request.Port, request.Fingerprints)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SSHTrustResult{Status: result.Status}, nil
	case protocol.MethodRepoInspect:
		var request protocol.RepoInspectParams
		if err := protocol.Decode(params, &request); err != nil || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid repository inspection request")
		}
		inspection, err := a.backend.InspectPath(ctx, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireInspection(inspection), nil
	case protocol.MethodRepoList:
		repos, err := a.backend.Repositories(ctx)
		if err != nil {
			return nil, hostRPCError(err)
		}
		out := make([]protocol.RepoSnapshot, 0, len(repos))
		for _, repo := range repos {
			out = append(out, toWireRepo(repo))
		}
		return protocol.RepoListResult{Repositories: out}, nil
	case protocol.MethodRepoGet:
		var request protocol.RepoIDParams
		if err := protocol.Decode(params, &request); err != nil || request.RepoID == "" {
			return nil, protocol.InvalidParamsError("invalid repository ID")
		}
		repo, err := a.backend.Repository(ctx, request.RepoID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRepo(repo), nil
	case protocol.MethodRepoAdd:
		var request protocol.RepoAddParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid repository request")
		}
		repo, err := a.backend.AddRepository(ctx, workspace.AddRepositoryRequest{
			Path: request.Path, Name: request.Name, DefaultBranch: request.DefaultBranch,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRepo(repo), nil
	case protocol.MethodRepoUpdate:
		var request protocol.RepoUpdateParams
		if err := protocol.Decode(params, &request); err != nil || request.RepoID == "" {
			return nil, protocol.InvalidParamsError("invalid repository request")
		}
		repo, err := a.backend.UpdateRepository(ctx, request.RepoID, request.Name)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRepo(repo), nil
	case protocol.MethodRepoRemove:
		var request protocol.RepoIDParams
		if err := protocol.Decode(params, &request); err != nil || request.RepoID == "" {
			return nil, protocol.InvalidParamsError("invalid repository ID")
		}
		if err := a.backend.RemoveRepository(ctx, request.RepoID); err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.RepoRemoveResult{RepoID: request.RepoID}, nil
	case protocol.MethodBranchList:
		var request protocol.BranchListParams
		if err := protocol.Decode(params, &request); err != nil || request.RepoID == "" {
			return nil, protocol.InvalidParamsError("invalid repository ID")
		}
		branches, err := a.backend.Branches(ctx, request.RepoID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		truncated := false
		if len(branches) > maxBranchList {
			branches = branches[:maxBranchList]
			truncated = true
		}
		out := make([]protocol.BranchSnapshot, 0, len(branches))
		for _, branch := range branches {
			out = append(out, toWireBranch(branch))
		}
		return protocol.BranchListResult{Branches: out, Truncated: truncated}, nil

	case protocol.MethodWorktreeList:
		var request protocol.WorktreeListParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid worktree request")
		}
		worktrees, err := a.backend.Worktrees(ctx, request.RepoID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		truncated := false
		if len(worktrees) > maxWorktreeList {
			worktrees = worktrees[:maxWorktreeList]
			truncated = true
		}
		out := make([]protocol.WorktreeSnapshot, 0, len(worktrees))
		for _, worktree := range worktrees {
			out = append(out, toWireWorktree(worktree))
		}
		return protocol.WorktreeListResult{Worktrees: out, Truncated: truncated}, nil
	case protocol.MethodWorktreeGet:
		var request protocol.WorktreeIDParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid worktree ID")
		}
		worktree, err := a.backend.Worktree(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireWorktree(worktree), nil
	case protocol.MethodWorktreeAdd:
		var request protocol.WorktreeAddParams
		if err := protocol.Decode(params, &request); err != nil || request.RepoID == "" {
			return nil, protocol.InvalidParamsError("invalid worktree request")
		}
		worktree, err := a.backend.AddWorktree(ctx, workspace.AddWorktreeRequest{
			RepoID: request.RepoID, Branch: request.Branch, BaseRef: request.BaseRef,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireWorktree(worktree), nil
	case protocol.MethodWorktreePreviewRemoval:
		var request protocol.WorktreeIDParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid worktree ID")
		}
		preview, err := a.backend.PreviewRemoval(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.WorktreeRemovalPreview{
			PathExists: preview.PathExists, DirtyFiles: preview.DirtyFiles,
			DirtyExact: preview.DirtyExact, UnmergedCommits: preview.UnmergedCommits,
			Branch: preview.Branch, BranchExists: preview.BranchExists,
		}, nil
	case protocol.MethodWorktreeRemove:
		var request protocol.WorktreeRemoveParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid worktree remove request")
		}
		result, err := a.backend.RemoveWorktree(ctx, request.WorktreeID, request.DeleteBranch)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRemoveWorktree(result), nil

	case protocol.MethodSessionList:
		var request protocol.SessionListParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid session list request")
		}
		sessions, err := a.backend.List(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		truncated := false
		if len(sessions) > maxSessionList {
			sessions = sessions[:maxSessionList]
			truncated = true
		}
		out := make([]protocol.SessionSnapshot, 0, len(sessions))
		for _, snapshot := range sessions {
			out = append(out, toWireSession(snapshot))
		}
		return protocol.SessionListResult{Sessions: out, Truncated: truncated}, nil
	case protocol.MethodSessionGet:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		snapshot, err := a.backend.Get(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSession(snapshot), nil
	case protocol.MethodSessionCreate:
		var request protocol.SessionCreateParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid create request")
		}
		result, err := a.backend.Create(ctx, session.CreateRequest{
			WorktreeID: request.WorktreeID, Title: request.Title,
			Harness: request.Harness, ProviderID: request.ProviderID,
			ApprovalMode: request.ApprovalMode,
			Cols:         request.Cols, Rows: request.Rows,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireLaunch(result), nil
	case protocol.MethodSessionUpdate:
		var request protocol.SessionUpdateParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session update request")
		}
		snapshot, err := a.backend.UpdateSession(ctx, request.SessionID, request.Title)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSession(snapshot), nil
	case protocol.MethodSessionRead:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		return protocol.SessionReadResult{Cleared: a.backend.ClearUnread(request.SessionID)}, nil
	case protocol.MethodSessionStop:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		snapshot, err := a.backend.Stop(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSession(snapshot), nil
	case protocol.MethodSessionResume:
		return a.relaunch(ctx, params, true)
	case protocol.MethodSessionRestart:
		return a.relaunch(ctx, params, false)
	case protocol.MethodSessionRemove:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session remove request")
		}
		result, err := a.backend.Remove(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRemoveSession(result), nil
	case protocol.MethodHarnessList:
		harnesses, err := a.backend.Harnesses(ctx)
		if err != nil {
			return nil, hostRPCError(err)
		}
		out := make([]protocol.HarnessSnapshot, 0, len(harnesses))
		for _, harnessInfo := range harnesses {
			out = append(out, toWireHarness(harnessInfo))
		}
		return protocol.HarnessListResult{Harnesses: out}, nil
	case protocol.MethodHostOverview:
		return a.overview(ctx)
	case protocol.MethodHostSubscribe:
		var request protocol.HostSubscribeParams
		if err := protocol.Decode(params, &request); err != nil || !protocol.ValidStreamID(request.StreamID) {
			return nil, protocol.InvalidParamsError("invalid stream ID")
		}
		if err := a.startSubscription(request.StreamID); err != nil {
			return nil, err
		}
		return protocol.HostSubscribeResult{Subscribed: true}, nil
	case protocol.MethodTerminalAttach:
		var request protocol.TerminalAttachParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid terminal attach request")
		}
		return a.attachTerminal(ctx, request)
	case protocol.MethodTerminalLease:
		var request protocol.TerminalLeaseParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid terminal lease request")
		}
		return a.leaseTerminal(request)
	case protocol.MethodProviderProbe:
		var request protocol.ProviderProbeParams
		if err := protocol.Decode(params, &request); err != nil || request.ProviderID == "" {
			return nil, protocol.InvalidParamsError("invalid provider ID")
		}
		cfg, err := a.resolver.Resolve(ctx, request.ProviderID)
		if err != nil {
			return nil, err
		}
		probe, err := provider.Probe(ctx, cfg)
		if err != nil {
			return nil, protocol.Errorf(protocol.ErrProviderResolve, "provider probe failed")
		}
		return protocol.ProviderProbeResult{Probe: protocol.ProbeResult{
			OK: probe.OK, Code: string(probe.Code), Status: probe.Status,
			LatencyMS: probe.Latency.Milliseconds(), Message: probe.Message,
		}}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (a *Agent) overview(ctx context.Context) (protocol.WorkspaceOverview, error) {
	repos, err := a.backend.Repositories(ctx)
	if err != nil {
		return protocol.WorkspaceOverview{}, hostRPCError(err)
	}
	sessions, err := a.backend.List(ctx, "")
	if err != nil {
		return protocol.WorkspaceOverview{}, hostRPCError(err)
	}
	byWorktree := make(map[string][]protocol.SessionSnapshot)
	for _, snapshot := range sessions {
		byWorktree[snapshot.WorktreeID] = append(byWorktree[snapshot.WorktreeID], toWireSession(snapshot))
	}
	out := protocol.WorkspaceOverview{
		GeneratedAt: time.Now().UTC(),
		Repos:       make([]protocol.RepoOverview, 0, len(repos)),
	}
	for _, repo := range repos {
		worktrees, err := a.backend.Worktrees(ctx, repo.ID)
		if err != nil {
			return protocol.WorkspaceOverview{}, hostRPCError(err)
		}
		repoView := protocol.RepoOverview{
			Repo:      toWireRepo(repo),
			Worktrees: make([]protocol.WorktreeOverview, 0, len(worktrees)),
		}
		for _, worktree := range worktrees {
			sessions := byWorktree[worktree.ID]
			if sessions == nil {
				sessions = []protocol.SessionSnapshot{}
			}
			repoView.Worktrees = append(repoView.Worktrees, protocol.WorktreeOverview{
				Worktree: toWireWorktree(worktree),
				Sessions: sessions,
			})
		}
		out.Repos = append(out.Repos, repoView)
	}
	return out, nil
}

func (a *Agent) relaunch(ctx context.Context, params json.RawMessage, resume bool) (any, error) {
	var request protocol.SessionIDParams
	if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
		return nil, protocol.InvalidParamsError("invalid session ID")
	}
	var result session.LaunchResult
	var err error
	if resume {
		result, err = a.backend.Resume(ctx, request.SessionID)
	} else {
		result, err = a.backend.Restart(ctx, request.SessionID)
	}
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireLaunch(result), nil
}

func (a *Agent) handleNotification(_ context.Context, method string, params json.RawMessage) {
	switch method {
	case protocol.MethodTerminalInput:
		var request protocol.TerminalInputParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		bridge, ok := a.terminal(request.StreamID)
		if !ok {
			return
		}
		data, err := protocol.DecodeBase64(request.DataB64, protocol.MaxTerminalInputBytes)
		if err != nil {
			return
		}
		_, _ = bridge.terminal.Write(data)
	case protocol.MethodTerminalResize:
		var request protocol.TerminalResizeParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		bridge, ok := a.terminal(request.StreamID)
		if !ok {
			return
		}
		_ = bridge.terminal.Resize(request.Cols, request.Rows)
	case protocol.MethodTerminalDetach, protocol.MethodStreamCancel:
		var request protocol.StreamCancelParams
		if err := protocol.Decode(params, &request); err != nil {
			return
		}
		a.cancelStream(request.StreamID)
	}
}

func hostRPCError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, session.ErrSessionNotFound):
		return protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
	case errors.Is(err, session.ErrLiveSession):
		return protocol.Errorf(protocol.ErrSessionLive, "session is live")
	case errors.Is(err, session.ErrSessionStarting):
		return protocol.Errorf(protocol.ErrSessionStarting, "session is starting")
	case errors.Is(err, session.ErrSessionNotLive):
		return protocol.Errorf(protocol.ErrSessionNotLive, "session is not live")
	case errors.Is(err, session.ErrTerminalUnavailable):
		return protocol.Errorf(protocol.ErrTerminalUnavailable, "terminal is unavailable")
	case errors.Is(err, session.ErrStaleIncarnation):
		return protocol.Errorf(protocol.ErrStaleIncarnation, "stale incarnation")
	case errors.Is(err, session.ErrStopIncomplete):
		return protocol.Errorf(protocol.ErrTerminalUnavailable, "process is still running")
	case errors.Is(err, ptyx.ErrInputLeaseHeld):
		return protocol.Errorf(protocol.ErrInputLeaseHeld, "input lease is held by another client")
	case errors.Is(err, session.ErrInvalidRequest):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, session.ErrNoResumeToken), errors.Is(err, session.ErrNotResumable),
		errors.Is(err, session.ErrResumeDataMissing):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, session.ErrProviderUnavailable):
		return protocol.Errorf(protocol.ErrProviderResolve, "provider is unavailable")
	case errors.Is(err, session.ErrTrustFailed):
		return protocol.Errorf(protocol.ErrTrustFailed, err.Error())
	case errors.Is(err, session.ErrWorktreeNotFound):
		return protocol.Errorf(protocol.ErrWorktreeNotFound, "worktree not found")
	case errors.Is(err, session.ErrWorktreeNotReady):
		return protocol.Errorf(protocol.ErrWorktreeNotReady, "worktree is not ready")
	case errors.Is(err, session.ErrWorktreeInconsistent):
		return protocol.Errorf(protocol.ErrWorktreeInconsistent, "worktree is inconsistent")

	case errors.Is(err, hostfs.ErrPathNotFound), errors.Is(err, workspace.ErrPathNotFound):
		return protocol.Errorf(protocol.ErrPathNotFound, "path not found")
	case errors.Is(err, hostfs.ErrNotDirectory), errors.Is(err, workspace.ErrNotDirectory):
		return protocol.Errorf(protocol.ErrNotDirectory, "path is not a directory")
	case errors.Is(err, hostfs.ErrInvalidPath):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, workspace.ErrCredentialExpired):
		return protocol.Errorf(protocol.ErrCredentialExpired, "the pending credential expired")
	case errors.Is(err, workspace.ErrSSHUnavailable):
		return protocol.Errorf(protocol.ErrSSHUnavailable, "ssh is unavailable")
	case errors.Is(err, workspace.ErrSSHHostKeyUnknown):
		return protocol.Errorf(protocol.ErrSSHHostKeyUnknown, err.Error())
	case errors.Is(err, workspace.ErrSSHTrustFailed):
		return protocol.Errorf(protocol.ErrSSHTrustFailed, err.Error())
	case errors.Is(err, workspace.ErrCloneAuthRequired):
		return protocol.Errorf(protocol.ErrGitAuthRequired, err.Error())
	case errors.Is(err, workspace.ErrCloneNetwork):
		return protocol.Errorf(protocol.ErrGitNetworkFailed, err.Error())
	case errors.Is(err, workspace.ErrCloneDestinationExists):
		return protocol.Errorf(protocol.ErrCloneDestinationExists, err.Error())
	case errors.Is(err, workspace.ErrCloneInvalidName):
		return protocol.Errorf(protocol.ErrCloneInvalidName, err.Error())
	case errors.Is(err, workspace.ErrGitIdentityMissing):
		return protocol.Errorf(protocol.ErrGitIdentityMissing, "git author identity is missing")
	case errors.Is(err, workspace.ErrGitInitFailed):
		return protocol.Errorf(protocol.ErrGitInitFailed, err.Error())
	case errors.Is(err, workspace.ErrGitCommitFailed):
		return protocol.Errorf(protocol.ErrGitCommitFailed, err.Error())
	case errors.Is(err, workspace.ErrRepoNotReady):
		return protocol.Errorf(protocol.ErrRepoNotReady, err.Error())
	case errors.Is(err, workspace.ErrRepoHasSessions):
		return protocol.Errorf(protocol.ErrRepoHasSessions, err.Error())
	case errors.Is(err, workspace.ErrRepoNotFound):
		return protocol.Errorf(protocol.ErrRepoNotFound, "repository not found")
	case errors.Is(err, workspace.ErrRepoExists):
		return protocol.Errorf(protocol.ErrRepoExists, "repository already exists")
	case errors.Is(err, workspace.ErrRepoNotGit):
		return protocol.Errorf(protocol.ErrRepoNotGit, "path is not a git repository")
	case errors.Is(err, workspace.ErrRepoBare):
		return protocol.Errorf(protocol.ErrRepoBare, "bare repositories are not supported")
	case errors.Is(err, workspace.ErrRepoEmpty):
		return protocol.Errorf(protocol.ErrRepoEmpty, "repository has no commits")
	case errors.Is(err, workspace.ErrRepoDetached):
		return protocol.Errorf(protocol.ErrRepoDetached, "repository HEAD is detached")
	case errors.Is(err, workspace.ErrRepoNotPrimary):
		return protocol.Errorf(protocol.ErrRepoNotPrimary, "path is not the primary checkout")
	case errors.Is(err, workspace.ErrRepoUnavailable), errors.Is(err, workspace.ErrGitUnavailable):
		return protocol.Errorf(protocol.ErrRepoUnavailable, "repository is unavailable")
	case errors.Is(err, workspace.ErrBranchNotFound):
		return protocol.Errorf(protocol.ErrBranchNotFound, "branch not found")
	case errors.Is(err, workspace.ErrBranchExists):
		return protocol.Errorf(protocol.ErrBranchExists, "branch already exists")
	case errors.Is(err, workspace.ErrWorktreeNotFound):
		return protocol.Errorf(protocol.ErrWorktreeNotFound, "worktree not found")
	case errors.Is(err, workspace.ErrWorktreeNotReady), errors.Is(err, workspace.ErrWorktreeMissing):
		return protocol.Errorf(protocol.ErrWorktreeNotReady, "worktree is not ready")
	case errors.Is(err, workspace.ErrWorktreeInconsistent):
		return protocol.Errorf(protocol.ErrWorktreeInconsistent, "worktree is inconsistent")
	case errors.Is(err, workspace.ErrWorktreeLocked):
		return protocol.Errorf(protocol.ErrWorktreeLocked, "worktree is locked")
	case errors.Is(err, workspace.ErrWorktreePrimary):
		return protocol.Errorf(protocol.ErrWorktreePrimary, "primary worktree cannot be removed")
	case errors.Is(err, workspace.ErrWorktreeHasSessions):
		return protocol.Errorf(protocol.ErrWorktreeHasSessions, "worktree still has sessions")
	case errors.Is(err, workspace.ErrWorktreeRemove):
		return protocol.Errorf(protocol.ErrWorktreeRemoveFailed, "worktree removal failed")
	case errors.Is(err, workspace.ErrInvalidRequest):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())

	case errors.Is(err, context.DeadlineExceeded):
		return protocol.RetryableErrorf(protocol.ErrHostTimeout, "host operation timed out")
	case errors.Is(err, context.Canceled):
		return protocol.Errorf(protocol.ErrStreamCanceled, "operation canceled")
	}
	var launch *session.LaunchError
	if errors.As(err, &launch) {
		return protocol.Errorf(protocol.ErrLaunchFailed,
			fmt.Sprintf("session launch failed at %s", launch.Stage))
	}
	return protocol.Errorf(protocol.ErrInternal, "host operation failed")
}
