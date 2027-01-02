package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostfs"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/trashx"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

const (
	maxSessionList  = 1000
	maxBranchList   = 1000
	maxWorktreeList = 1000
)

// maxGitPathTargets bounds one staging or discard batch (the status limit).
const maxGitPathTargets = 10_000

func (a *Agent) handleRequest(ctx context.Context, method string, params json.RawMessage) (any, error) {
	result, err := a.dispatch(ctx, method, params)
	if err != nil {
		a.logRPCError(method, err)
	}
	return result, err
}

func (a *Agent) dispatch(ctx context.Context, method string, params json.RawMessage) (any, error) {
	if a.quiescing.Load() && createsSessionMethod(method) {
		return nil, protocol.Errorf(protocol.ErrHostRestarting, "host is restarting")
	}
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
		if request.Name == nil && request.DefaultBranch == nil {
			return nil, protocol.Errorf(protocol.ErrInvalidRequest, "repository name or default branch is required")
		}
		repo, err := a.backend.UpdateRepository(ctx, request.RepoID, workspace.UpdateRepositoryRequest{
			Name: request.Name, DefaultBranch: request.DefaultBranch,
		})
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
		branches, err := a.backend.Branches(ctx, request.RepoID, request.IncludeRemotes)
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
		sessions, err := a.backend.List(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.WorktreeRemovalPreview{
			PathExists: preview.PathExists, DirtyFiles: preview.DirtyFiles,
			DirtyExact: preview.DirtyExact, UnmergedCommits: preview.UnmergedCommits,
			Branch: preview.Branch, BranchExists: preview.BranchExists,
			SessionCount: len(sessions),
		}, nil
	case protocol.MethodWorktreeRemove:
		var request protocol.WorktreeRemoveParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid worktree remove request")
		}
		result, err := a.backend.RemoveWorktree(ctx, request.WorktreeID, RemoveWorktreeOptions{
			DeleteBranch: request.DeleteBranch, RemoveSessions: request.RemoveSessions,
			RequireMergedAndClean: request.RequireMergedAndClean,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireRemoveWorktree(result), nil

	case protocol.MethodReviewList:
		return a.handleReviewList(ctx, params)
	case protocol.MethodReviewCreateThread:
		return a.handleReviewCreateThread(ctx, params)
	case protocol.MethodReviewAddComment:
		return a.handleReviewAddComment(ctx, params)
	case protocol.MethodReviewUpdateComment:
		return a.handleReviewUpdateComment(ctx, params)
	case protocol.MethodReviewDeleteThread:
		return a.handleReviewDeleteThread(ctx, params)
	case protocol.MethodReviewSetResolved:
		return a.handleReviewSetResolved(ctx, params)
	case protocol.MethodReviewMarkSent:
		return a.handleReviewMarkSent(ctx, params)
	case protocol.MethodReviewSetView:
		return a.handleReviewSetView(ctx, params)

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
	case protocol.MethodHostUpgrade:
		return a.handleHostUpgrade(params)
	case protocol.MethodSessionCreate:
		var request protocol.SessionCreateParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid create request")
		}
		result, err := a.backend.Create(ctx, session.CreateRequest{
			WorktreeID: request.WorktreeID, Title: request.Title,
			Kind:    session.Kind(request.Kind),
			Harness: request.Harness, ProviderID: request.ProviderID,
			ApprovalMode: request.ApprovalMode, PermissionMode: session.ChatPermissionMode(request.PermissionMode),
			Cwd: request.Cwd, Cols: request.Cols, Rows: request.Rows,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireLaunch(result), nil
	case protocol.MethodBotList:
		return a.handleBotList(ctx)
	case protocol.MethodBotGet:
		return a.handleBotGet(ctx, params)
	case protocol.MethodBotCreate:
		return a.handleBotCreate(ctx, params)
	case protocol.MethodBotUpdate:
		return a.handleBotUpdate(ctx, params)
	case protocol.MethodBotUpdateSwitch:
		return a.handleBotUpdateSwitch(ctx, params)
	case protocol.MethodBotDelete:
		return a.handleBotDelete(ctx, params)
	case protocol.MethodBotChats:
		return a.handleBotChats(ctx, params)
	case protocol.MethodBotChatHome:
		return a.handleBotChatHome(ctx, params)
	case protocol.MethodBotChatFresh:
		return a.handleBotChatFresh(ctx, params)
	case protocol.MethodBotWake:
		return a.handleBotWake(ctx, params)
	case protocol.MethodBotFileList:
		return a.handleBotFileList(ctx, params)
	case protocol.MethodBotFileRead:
		return a.handleBotFileRead(ctx, params)
	case protocol.MethodBotFilePreview:
		return a.handleBotFilePreview(ctx, params)
	case protocol.MethodBotFileStat:
		return a.handleBotFileStat(ctx, params)
	case protocol.MethodBotFileRange:
		return a.handleBotFileRange(ctx, params)
	case protocol.MethodGroupWorkspaceCreate:
		return a.handleGroupWorkspaceCreate(ctx, params)
	case protocol.MethodGroupWorkspaceDelete:
		return a.handleGroupWorkspaceDelete(ctx, params)
	case protocol.MethodGroupMemberSession:
		return a.handleGroupMemberSession(ctx, params)
	case protocol.MethodGroupMemberClose:
		return a.handleGroupMemberClose(ctx, params)
	case protocol.MethodGroupMemberTurnFiles:
		return a.handleGroupMemberTurnFiles(ctx, params)
	case protocol.MethodGroupFileList:
		return a.handleGroupFileList(ctx, params)
	case protocol.MethodGroupFileRead:
		return a.handleGroupFileRead(ctx, params)
	case protocol.MethodGroupFilePreview:
		return a.handleGroupFilePreview(ctx, params)
	case protocol.MethodGroupFileStat:
		return a.handleGroupFileStat(ctx, params)
	case protocol.MethodGroupFileRange:
		return a.handleGroupFileRange(ctx, params)
	case protocol.MethodGroupAttachmentUpload:
		return a.handleGroupAttachmentUpload(ctx, params)
	case protocol.MethodGroupAttachmentDelete:
		return a.handleGroupAttachmentDelete(ctx, params)
	case protocol.MethodSessionChatActivity:
		return a.handleSessionChatActivity(ctx, params)
	case protocol.MethodWorkerStart:
		return a.handleWorkerStart(ctx, params)
	case protocol.MethodWorkerSend:
		return a.handleWorkerSend(ctx, params)
	case protocol.MethodWorkerStop:
		return a.handleWorkerStop(ctx, params)
	case protocol.MethodSessionUpdate:
		var request protocol.SessionUpdateParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session update request")
		}
		if request.Title == "" && request.PermissionMode == nil {
			return nil, protocol.InvalidParamsError("session update requires a title or permission mode")
		}
		var snapshot session.Snapshot
		var effective session.ChatPermissionMode
		var err error
		if request.Title != "" {
			snapshot, err = a.backend.UpdateSession(ctx, request.SessionID, request.Title)
			if err != nil {
				return nil, hostRPCError(err)
			}
		}
		if request.PermissionMode != nil {
			effective, err = a.backend.UpdateChatPermissionMode(ctx, request.SessionID, session.ChatPermissionMode(*request.PermissionMode))
			if err != nil {
				return nil, hostRPCError(err)
			}
			snapshot, err = a.backend.Get(ctx, request.SessionID)
			if err != nil {
				return nil, hostRPCError(err)
			}
		}
		wire := toWireSession(snapshot)
		if request.PermissionMode != nil {
			wire.EffectivePermissionMode = string(effective)
		}
		return wire, nil
	case protocol.MethodSessionPrompt:
		var request protocol.SessionPromptParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid prompt request")
		}
		queueIfActive := request.Input.Delivery == "queue-if-active"
		outcome, err := a.backend.SendChatPrompt(ctx, request.SessionID, request.Input.Text, request.Input.Attachments, queueIfActive)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionPromptResult{
			TurnID: outcome.TurnID, QueueID: outcome.QueueID, Queued: outcome.Queued,
		}, nil
	case protocol.MethodSessionTerminalPrompt:
		return a.handleSessionTerminalPrompt(ctx, params)
	case protocol.MethodSessionHandoffTerminal:
		var request protocol.SessionHandoffTerminalParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid handoff request")
		}
		result, err := a.backend.HandoffChatToTerminal(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionLaunchResult{
			Session:  toWireSession(result.Session),
			Warnings: result.Warnings,
		}, nil
	case protocol.MethodSessionCommands:
		var request protocol.SessionCommandsParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid commands list request")
		}
		commands, err := a.backend.ChatCommands(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		result := protocol.SessionCommandsResult{Commands: make([]protocol.ChatCommandSnapshot, 0, len(commands))}
		for _, command := range commands {
			result.Commands = append(result.Commands, protocol.ChatCommandSnapshot{
				Name:         command.Name,
				Description:  command.Description,
				Kind:         command.Kind,
				ArgumentHint: command.ArgumentHint,
				Aliases:      command.Aliases,
				Builtin:      command.Builtin,
				Path:         command.Path,
				Scope:        command.Scope,
			})
		}
		return result, nil
	case protocol.MethodSessionAttachments:
		var request protocol.SessionAttachmentsListParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid attachments list request")
		}
		attachments, err := a.backend.ChatAttachments(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		result := protocol.SessionAttachmentsListResult{Attachments: make([]protocol.ChatAttachmentSnapshot, 0, len(attachments))}
		for _, attachment := range attachments {
			result.Attachments = append(result.Attachments, chatAttachmentSnapshot(attachment))
		}
		return result, nil
	case protocol.MethodSessionUploadAttachment:
		var request protocol.SessionAttachmentUploadParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid attachment upload request")
		}
		data, err := protocol.DecodeBase64(request.Data, protocol.MaxChatAttachmentBytes)
		if err != nil {
			return nil, protocol.InvalidParamsError("invalid attachment data")
		}
		attachment, err := a.backend.UploadChatAttachment(ctx, request.SessionID, request.Name, request.Mime, data)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionAttachmentUploadResult{Attachment: chatAttachmentSnapshot(attachment)}, nil
	case protocol.MethodSessionAttachmentPreview:
		var request protocol.SessionAttachmentPreviewParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.AttachmentID == "" {
			return nil, protocol.InvalidParamsError("invalid attachment preview request")
		}
		attachment, data, err := a.backend.ReadChatAttachment(ctx, request.SessionID, request.AttachmentID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionAttachmentPreviewResult{
			Mime: attachment.Mime, DataB64: protocol.EncodeBase64(data),
		}, nil
	case protocol.MethodSessionStageFile:
		var request protocol.SessionStageFileParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid file stage request")
		}
		data, err := protocol.DecodeBase64(request.Data, protocol.MaxChatStagedFileBytes)
		if err != nil {
			return nil, protocol.InvalidParamsError("invalid file data")
		}
		file, err := a.backend.StageChatFile(ctx, request.SessionID, request.Name, data)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionStageFileResult{Path: file.Path, Name: file.Name, Size: file.Size}, nil
	case protocol.MethodSessionDeleteAttachment:
		var request protocol.SessionAttachmentDeleteParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.AttachmentID == "" {
			return nil, protocol.InvalidParamsError("invalid attachment delete request")
		}
		if err := a.backend.DeleteChatAttachment(ctx, request.SessionID, request.AttachmentID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionQueue:
		var request protocol.SessionQueueParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid queue request")
		}
		queueID, err := a.backend.QueueChatWithAttachments(ctx, request.SessionID, request.Text, request.Author, request.Attachments)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionQueueResult{QueueID: queueID}, nil
	case protocol.MethodSessionQueueList:
		var request protocol.SessionQueueListParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid queue list request")
		}
		state, err := a.backend.ChatQueueState(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		result := protocol.SessionQueueListResult{Queue: make([]protocol.ChatQueueItemSnapshot, 0, len(state.Items))}
		for _, item := range state.Items {
			result.Queue = append(result.Queue, protocol.ChatQueueItemSnapshot{
				QueueID: item.QueueID, Position: item.Position, Text: item.Text,
				Attachments: item.Attachments, Author: item.Author, CreatedAt: item.CreatedAt,
			})
		}
		if state.PauseReason != "" {
			result.Pause = &protocol.ChatQueuePauseSnapshot{Reason: state.PauseReason}
			if state.PausedAt != nil {
				result.Pause.At = *state.PausedAt
			}
		}
		return result, nil
	case protocol.MethodSessionQueuedSend:
		var request protocol.SessionQueuedSendParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.QueueID == "" {
			return nil, protocol.InvalidParamsError("invalid queued send request")
		}
		turnID, err := a.backend.SendQueuedChat(ctx, request.SessionID, request.QueueID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionPromptResult{TurnID: turnID}, nil
	case protocol.MethodSessionQueueResume:
		var request protocol.SessionQueuedResumeParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid queue resume request")
		}
		started, err := a.backend.ResumeQueuedChat(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.SessionQueuedResumeResult{Started: started}, nil
	case protocol.MethodSessionQueuedUpdate:
		var request protocol.SessionQueuedUpdateParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.QueueID == "" {
			return nil, protocol.InvalidParamsError("invalid queued update request")
		}
		if err := a.backend.UpdateQueuedChat(ctx, request.SessionID, request.QueueID, request.Text); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionQueuedDelete:
		var request protocol.SessionQueuedDeleteParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.QueueID == "" {
			return nil, protocol.InvalidParamsError("invalid queued delete request")
		}
		if err := a.backend.DeleteQueuedChat(ctx, request.SessionID, request.QueueID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionSteer:
		var request protocol.SessionSteerParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid steer request")
		}
		if err := a.backend.SteerChat(ctx, request.SessionID, request.Text); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionSteerQueued:
		var request protocol.SessionSteerQueuedParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.QueueID == "" {
			return nil, protocol.InvalidParamsError("invalid queued steer request")
		}
		if err := a.backend.SteerQueuedChat(ctx, request.SessionID, request.QueueID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionCancelTurn:
		var request protocol.SessionCancelTurnParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.TurnID == "" {
			return nil, protocol.InvalidParamsError("invalid turn cancel request")
		}
		if err := a.backend.CancelChatTurn(ctx, request.SessionID, request.TurnID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionRespondPermission:
		var request protocol.SessionRespondPermissionParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.RequestID == "" {
			return nil, protocol.InvalidParamsError("invalid permission response")
		}
		if err := a.backend.RespondChatPermission(ctx, request.SessionID, request.RequestID, request.Decision); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionRespondQuestion:
		var request protocol.SessionRespondQuestionParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.RequestID == "" {
			return nil, protocol.InvalidParamsError("invalid question response")
		}
		if err := a.backend.RespondChatQuestion(ctx, request.SessionID, request.RequestID, request.Answers); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionChatHistory:
		var request protocol.SessionChatHistoryParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid chat history request")
		}
		page, err := a.backend.ChatHistory(ctx, request.SessionID, request.BeforeOrdinal, request.Limit)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireChatHistory(page), nil
	case protocol.MethodSessionChatSubagentHistory:
		var request protocol.SessionChatSubagentHistoryParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" || request.AgentID == "" {
			return nil, protocol.InvalidParamsError("invalid subagent history request")
		}
		page, err := a.backend.ChatSubagentHistory(ctx, request.SessionID, request.AgentID, request.BeforeOrdinal, request.Limit)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSubagentHistory(page), nil
	case protocol.MethodSessionStopBackgroundTask:
		var request protocol.SessionStopBackgroundTaskParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid background task stop request")
		}
		if err := a.backend.StopBackgroundTask(ctx, request.SessionID, request.TaskID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodSessionRead:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		return protocol.SessionReadResult{Cleared: a.backend.ClearUnread(request.SessionID)}, nil
	case protocol.MethodSessionAcknowledge:
		var request protocol.SessionIDParams
		if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
			return nil, protocol.InvalidParamsError("invalid session ID")
		}
		snapshot, err := a.backend.Acknowledge(ctx, request.SessionID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireSession(snapshot), nil
	case protocol.MethodFileList:
		var request protocol.FileListParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid file list request")
		}
		listing, err := a.backend.ListFiles(ctx, request.WorktreeID, request.Path, fsx.ListOptions{
			Offset:          request.Offset,
			Limit:           request.Limit,
			IncludeIgnored:  !request.HideIgnored,
			IncludeDotfiles: !request.HideDotfiles,
			Sort:            request.Sort,
			Direction:       request.Direction,
			Revision:        request.Revision,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireFileListing(listing), nil
	case protocol.MethodFileIndex:
		var request protocol.FileIndexParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid file index request")
		}
		index, err := a.backend.FileIndex(ctx, request.WorktreeID, workspace.FileIndexRequest{
			IncludeIgnored:  !request.HideIgnored,
			IncludeDotfiles: !request.HideDotfiles,
			Query:           request.Query,
			Scope:           request.Scope,
			Limit:           request.Limit,
			Force:           request.Force,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileIndexResult{
			Paths: index.Paths, Total: index.Total, Truncated: index.Truncated,
			IndexTruncated: index.IndexTruncated, Filtered: index.Filtered,
			Revision: index.Revision, BuiltAt: index.BuiltAt,
		}, nil
	case protocol.MethodFileRead:
		var request protocol.FileReadParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file read request")
		}
		content, err := a.backend.ReadFile(ctx, request.WorktreeID, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireFileContent(content), nil
	case protocol.MethodFilePreview:
		var request protocol.FilePreviewParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file preview request")
		}
		preview, err := a.backend.ReadFilePreview(ctx, request.WorktreeID, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		if int64(len(preview.Data)) > imagex.MaxPreviewBytes {
			return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large to preview")
		}
		return protocol.FilePreviewResult{
			Path:    preview.Path,
			DataB64: protocol.EncodeBase64(preview.Data),
			Size:    preview.Size,
			ETag:    preview.ETag,
		}, nil
	case protocol.MethodFileRange:
		var request protocol.FileRangeParams
		if err := protocol.Decode(params, &request); err != nil ||
			request.WorktreeID == "" || request.Path == "" ||
			request.Offset < 0 || request.Length <= 0 ||
			request.Length > protocol.MaxFileRangeBytes {
			return nil, protocol.InvalidParamsError("invalid file range request")
		}
		fileRange, err := a.backend.ReadFileRange(ctx, request.WorktreeID, request.Path, request.Offset, request.Length)
		if err != nil {
			return nil, hostRPCError(err)
		}
		if int64(len(fileRange.Data)) > protocol.MaxFileRangeBytes {
			return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file range is too large")
		}
		return protocol.FileRangeResult{
			Path:    fileRange.Path,
			Offset:  fileRange.Offset,
			Length:  int64(len(fileRange.Data)),
			Size:    fileRange.Size,
			ETag:    fileRange.ETag,
			EOF:     fileRange.EOF,
			DataB64: protocol.EncodeBase64(fileRange.Data),
		}, nil
	case protocol.MethodFileWrite:
		var request protocol.FileWriteParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file write request")
		}
		if len(request.Data) > protocol.MaxFileTextBytes {
			return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large to write")
		}
		options, ok := fileWriteOptions(request.Precondition, request.ExpectedETag)
		if !ok {
			return nil, protocol.InvalidParamsError("invalid write precondition")
		}
		result, err := a.backend.WriteFile(ctx, request.WorktreeID, request.Path, []byte(request.Data), options)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileWriteResult{Size: result.Size, ETag: result.ETag}, nil
	case protocol.MethodFileStat:
		var request protocol.FileStatParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file stat request")
		}
		result, err := a.backend.StatFile(ctx, request.WorktreeID, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileStatResult{
			Path: result.Path, Kind: result.Kind.String(), Size: result.Size,
			ETag: result.ETag, ModifiedAtMillis: result.ModifiedAtMillis,
			ResolvedPath: result.ResolvedPath,
		}, nil
	case protocol.MethodFileCreate:
		var request protocol.FileCreateParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file create request")
		}
		kind, ok := fileKind(request.Kind)
		if !ok {
			return nil, protocol.InvalidParamsError("invalid file kind")
		}
		result, err := a.backend.CreateFile(ctx, request.WorktreeID, request.Path, kind)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileCreateResult{Path: result.Path, Kind: result.Kind.String(), ETag: result.ETag}, nil
	case protocol.MethodFileUploadBegin:
		var request protocol.FileUploadBeginParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Name == "" || request.Size < 0 {
			return nil, protocol.InvalidParamsError("invalid upload begin request")
		}
		if request.Size > protocol.MaxFileUploadBytes {
			return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large")
		}
		result, err := a.backend.BeginFileUpload(ctx, request.WorktreeID, request.Directory, request.Name, request.Size)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileUploadBeginResult{UploadID: result.UploadID, ChunkSize: result.ChunkSize}, nil
	case protocol.MethodFileUploadChunk:
		var request protocol.FileUploadChunkParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.UploadID == "" || request.Offset < 0 || request.Data == "" {
			return nil, protocol.InvalidParamsError("invalid upload chunk request")
		}
		data, err := protocol.DecodeBase64(request.Data, protocol.MaxUploadChunkBytes)
		if err != nil {
			return nil, protocol.InvalidParamsError("invalid upload chunk data")
		}
		received, err := a.backend.WriteFileUploadChunk(ctx, request.WorktreeID, request.UploadID, request.Offset, data)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileUploadChunkResult{Received: received}, nil
	case protocol.MethodFileUploadComplete:
		var request protocol.FileUploadCompleteParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.UploadID == "" {
			return nil, protocol.InvalidParamsError("invalid upload complete request")
		}
		result, err := a.backend.CompleteFileUpload(ctx, request.WorktreeID, request.UploadID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileUploadCompleteResult{Path: result.Path, Renamed: result.Renamed, Size: result.Size}, nil
	case protocol.MethodFileUploadAbort:
		var request protocol.FileUploadAbortParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.UploadID == "" {
			return nil, protocol.InvalidParamsError("invalid upload abort request")
		}
		if err := a.backend.AbortFileUpload(ctx, request.WorktreeID, request.UploadID); err != nil {
			return nil, hostRPCError(err)
		}
		return map[string]any{"ok": true}, nil
	case protocol.MethodFileRename:
		var request protocol.FileRenameParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" ||
			request.From == "" || request.To == "" {
			return nil, protocol.InvalidParamsError("invalid file rename request")
		}
		if err := a.backend.RenameFile(ctx, request.WorktreeID, request.From, request.To); err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileRenameResult{From: request.From, To: request.To}, nil
	case protocol.MethodFileMove, protocol.MethodFileCopy:
		var request protocol.FilePairsParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || len(request.Items) == 0 {
			return nil, protocol.InvalidParamsError("invalid file transfer request")
		}
		pairs := make([][2]string, 0, len(request.Items))
		for _, item := range request.Items {
			if item.From == "" || item.To == "" {
				return nil, protocol.InvalidParamsError("invalid file transfer paths")
			}
			pairs = append(pairs, [2]string{item.From, item.To})
		}
		var (
			results []workspace.FileOpResult
			err     error
		)
		if method == protocol.MethodFileMove {
			results, err = a.backend.MoveFiles(ctx, request.WorktreeID, pairs)
		} else {
			results, err = a.backend.CopyFiles(ctx, request.WorktreeID, pairs)
		}
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireFileBatch(results), nil
	case protocol.MethodFileRemove:
		var request protocol.FileRemoveParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || len(request.Paths) == 0 {
			return nil, protocol.InvalidParamsError("invalid file remove request")
		}
		results, err := a.backend.RemoveFiles(ctx, request.WorktreeID, request.Paths, request.MissingOK)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireFileBatch(results), nil
	case protocol.MethodFileCopyPaths:
		var request protocol.FileCopyPathsParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || len(request.Paths) == 0 {
			return nil, protocol.InvalidParamsError("invalid copy paths request")
		}
		relative := request.Format != protocol.FileCopyPathAbsolute
		if request.Format != "" && request.Format != protocol.FileCopyPathAbsolute && request.Format != protocol.FileCopyPathRelative {
			return nil, protocol.InvalidParamsError("invalid copy path format")
		}
		paths, err := a.backend.CopyFilePaths(ctx, request.WorktreeID, request.Paths, relative)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileCopyPathsResult{Paths: paths}, nil
	case protocol.MethodFileTrash:
		var request protocol.FileTrashParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || len(request.Paths) == 0 {
			return nil, protocol.InvalidParamsError("invalid file trash request")
		}
		result, err := a.backend.TrashFiles(ctx, request.WorktreeID, request.Paths, request.AllowPermanentFallback)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireTrashResult(result), nil
	case protocol.MethodFileRestore:
		var request protocol.FileRestoreTrashParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.OperationID == "" {
			return nil, protocol.InvalidParamsError("invalid trash restore request")
		}
		results, err := a.backend.RestoreTrash(ctx, request.WorktreeID, request.OperationID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileRestoreTrashResult{Results: toWireTrashItemResults(results)}, nil
	case protocol.MethodFileListTrash:
		var request protocol.FileStatParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid trash list request")
		}
		operations, err := a.backend.ListTrash(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.FileTrashListResult{Operations: toWireTrashOperations(operations)}, nil
	case protocol.MethodGitStatus:
		var request protocol.GitStatusParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid git status request")
		}
		status, err := a.backend.GitStatus(ctx, request.WorktreeID, request.IncludeStats)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitStatus(status), nil
	case protocol.MethodGitCheckIgnore:
		var request protocol.GitCheckIgnoreParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid git check-ignore request")
		}
		ignored, err := a.backend.GitCheckIgnore(ctx, request.WorktreeID, request.Paths)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitCheckIgnoreResult{Ignored: ignored}, nil
	case protocol.MethodGitDiff:
		var request protocol.GitDiffParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid git diff request")
		}
		scope := gitx.DiffScope(request.Scope)
		if request.Scope == "" {
			scope = gitx.DiffUnstaged
		}
		diff, err := a.backend.GitDiff(ctx, request.WorktreeID, request.Path, scope)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitDiffResult{
			Patch: diff.Patch, Truncated: diff.Truncated, Binary: diff.Binary,
			Additions: diff.Additions, Deletions: diff.Deletions,
		}, nil
	case protocol.MethodGitFileAtRevision:
		var request protocol.GitFileAtRevisionParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid file-at-revision request")
		}
		content, err := a.backend.GitFileAtRevision(ctx, request.WorktreeID, request.Rev, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitFileAtRevisionResult{
			Rev: request.Rev, OID: content.OID, Text: content.Text,
			Binary: content.Binary, TooLarge: content.TooLarge,
		}, nil
	case protocol.MethodGitApplyPatch:
		var request protocol.GitApplyPatchParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" ||
			request.Path == "" || request.Patch == "" {
			return nil, protocol.InvalidParamsError("invalid apply-patch request")
		}
		switch request.Mode {
		case "stage", "unstage", "discard":
		default:
			return nil, protocol.InvalidParamsError("invalid apply-patch mode")
		}
		if err := a.backend.GitApplyPatch(ctx, request.WorktreeID, request.Path, request.Patch, request.Mode); err != nil {
			if errors.Is(err, gitx.ErrInvalidArgument) {
				return nil, protocol.Errorf(protocol.ErrApplyPatchFailed, err.Error())
			}
			return nil, hostRPCError(err)
		}
		return protocol.GitApplyPatchResult{Path: request.Path, Mode: request.Mode}, nil
	case protocol.MethodGitBlame:
		var request protocol.GitBlameParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid blame request")
		}
		blame, err := a.backend.GitBlame(ctx, request.WorktreeID, request.Path)
		if err != nil {
			return nil, hostRPCError(err)
		}
		lines := make([]protocol.GitBlameLine, 0, len(blame.Lines))
		for _, line := range blame.Lines {
			lines = append(lines, protocol.GitBlameLine{
				Line: line.Line, OID: line.OID, Author: line.Author,
				AuthorTime: line.AuthorTime, Summary: line.Summary, Committed: line.Committed,
			})
		}
		return protocol.GitBlameResult{Lines: lines, Truncated: blame.Truncated}, nil
	case protocol.MethodGitLog:
		var request protocol.GitLogParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid log request")
		}
		page, err := a.backend.GitLog(ctx, request.WorktreeID, gitx.LogOptions{
			Limit: request.Limit,
			Skip:  request.Skip,
			Ref:   request.Ref,
			Path:  request.Path,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitLog(page), nil
	case protocol.MethodGitCommitDetail:
		var request protocol.GitCommitDetailParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.OID == "" {
			return nil, protocol.InvalidParamsError("invalid commit detail request")
		}
		detail, err := a.backend.GitCommitDetail(ctx, request.WorktreeID, request.OID, request.Parent)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitCommitDetail(detail), nil
	case protocol.MethodGitRevisionDiff:
		var request protocol.GitRevisionDiffParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.To == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid revision diff request")
		}
		diff, err := a.backend.GitRevisionFileDiff(ctx, request.WorktreeID, gitx.RevisionDiffInput{
			From:    request.From,
			To:      request.To,
			Path:    request.Path,
			OldPath: request.OldPath,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitDiffResult{
			Patch:     diff.Patch,
			Truncated: diff.Truncated,
			Binary:    diff.Binary,
			Additions: diff.Additions,
			Deletions: diff.Deletions,
		}, nil
	case protocol.MethodGitStage:
		return a.handleGitPaths(ctx, params, true)
	case protocol.MethodGitUnstage:
		return a.handleGitPaths(ctx, params, false)
	case protocol.MethodGitDiscardPaths:
		var request protocol.GitDiscardParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid discard request")
		}
		if len(request.Targets) == 0 || len(request.Targets) > maxGitPathTargets {
			return nil, protocol.InvalidParamsError("invalid discard targets")
		}
		result, err := a.backend.GitDiscardPaths(ctx, request.WorktreeID,
			toGitPathTargets(request.Targets), request.ExpectedRevision)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitBatch(result), nil
	case protocol.MethodGitResolve:
		var request protocol.GitResolveConflictParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Path == "" {
			return nil, protocol.InvalidParamsError("invalid resolve request")
		}
		if err := a.backend.GitResolveConflict(ctx, request.WorktreeID, request.Path); err != nil {
			return nil, hostRPCError(err)
		}
		return struct{}{}, nil
	case protocol.MethodGitCommit:
		var request protocol.GitCommitParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Message == "" {
			return nil, protocol.InvalidParamsError("invalid commit request")
		}
		result, err := a.backend.GitCommit(ctx, request.WorktreeID, request.Message, gitx.CommitOptions{
			All: request.All, SignOff: request.SignOff, AllowEmpty: request.AllowEmpty, NoVerify: request.NoVerify,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitCommit(result), nil
	case protocol.MethodGitAmend:
		var request protocol.GitAmendParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid amend request")
		}
		result, err := a.backend.GitAmend(ctx, request.WorktreeID, request.Message, gitx.AmendOptions{Sign: request.Sign})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitCommit(result), nil
	case protocol.MethodGitRemotes:
		var request protocol.GitOperationParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid remotes request")
		}
		remotes, err := a.backend.GitRemotes(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		result := protocol.GitRemotesResult{Remotes: make([]protocol.GitRemote, 0, len(remotes))}
		for _, remote := range remotes {
			result.Remotes = append(result.Remotes, protocol.GitRemote{
				Name: remote.Name, FetchURL: remote.FetchURL, PushURL: remote.PushURL,
			})
		}
		return result, nil
	case protocol.MethodGitFetch:
		var request protocol.GitFetchParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid fetch request")
		}
		if err := a.backend.GitFetch(ctx, request.WorktreeID, request.Remote); err != nil {
			return nil, hostRPCError(err)
		}
		return struct{}{}, nil
	case protocol.MethodGitPull:
		var request protocol.GitPullParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid pull request")
		}
		result, err := a.backend.GitPull(ctx, request.WorktreeID, request.Rebase)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitUpstream(result), nil
	case protocol.MethodGitPush:
		var request protocol.GitPushParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid push request")
		}
		result, err := a.backend.GitPush(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitUpstream(result), nil
	case protocol.MethodGitPublish:
		var request protocol.GitPushParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid publish request")
		}
		result, err := a.backend.GitPublish(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitUpstream(result), nil
	case protocol.MethodGitPushTo:
		var request protocol.GitPushToParams
		if err := protocol.Decode(params, &request); err != nil ||
			request.WorktreeID == "" || request.Remote == "" || request.RemoteBranch == "" {
			return nil, protocol.InvalidParamsError("invalid push-to request")
		}
		result, err := a.backend.GitPushTo(ctx, request.WorktreeID, gitx.PushToInput{
			Remote: request.Remote, LocalBranch: request.LocalBranch, RemoteBranch: request.RemoteBranch,
		})
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitUpstream(result), nil
	case protocol.MethodGitMerge:
		var request protocol.GitMergeParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.Ref == "" {
			return nil, protocol.InvalidParamsError("invalid merge request")
		}
		result, err := a.backend.GitMerge(ctx, request.WorktreeID, request.Ref)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitIntegration(result), nil
	case protocol.MethodGitCherryPick:
		var request protocol.GitPickParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.OID == "" {
			return nil, protocol.InvalidParamsError("invalid cherry-pick request")
		}
		result, err := a.backend.GitCherryPick(ctx, request.WorktreeID, request.OID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitIntegration(result), nil
	case protocol.MethodGitRevert:
		var request protocol.GitPickParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.OID == "" {
			return nil, protocol.InvalidParamsError("invalid revert request")
		}
		result, err := a.backend.GitRevert(ctx, request.WorktreeID, request.OID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitIntegration(result), nil
	case protocol.MethodGitReset:
		var request protocol.GitResetParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.OID == "" {
			return nil, protocol.InvalidParamsError("invalid reset request")
		}
		result, err := a.backend.GitReset(ctx, request.WorktreeID, request.OID, request.Mode)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitResetResult{OID: result.OID, Branch: result.Branch}, nil
	case protocol.MethodGitOperationState:
		var request protocol.GitOperationParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid operation state request")
		}
		state, err := a.backend.GitOperationState(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitOperationStatusResult{Operation: string(state)}, nil
	case protocol.MethodGitContinue:
		var request protocol.GitOperationParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid continue request")
		}
		result, err := a.backend.GitContinueOperation(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return toWireGitIntegration(result), nil
	case protocol.MethodGitAbort:
		var request protocol.GitOperationParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid abort request")
		}
		state, err := a.backend.GitAbortOperation(ctx, request.WorktreeID)
		if err != nil {
			return nil, hostRPCError(err)
		}
		return protocol.GitAbortResult{Operation: string(state)}, nil
	case protocol.MethodFileWatch:
		var request protocol.FileWatchParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid file watch request")
		}
		return a.startFileWatch(request.StreamID, request)
	case protocol.MethodFileWatchRoots:
		var request protocol.FileWatchRootsParams
		if err := protocol.Decode(params, &request); err != nil || !protocol.ValidStreamID(request.StreamID) {
			return nil, protocol.InvalidParamsError("invalid file watch roots request")
		}
		return a.updateFileWatchRoots(request.StreamID, request.Roots)
	case protocol.MethodFileSearch:
		var request protocol.FileSearchParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" ||
			request.SearchID == "" {
			return nil, protocol.InvalidParamsError("invalid file search request")
		}
		searchCtx, searchCancel := context.WithCancel(ctx)
		key := request.WorktreeID + "\x00" + request.SearchID
		entry := &searchEntry{cancel: searchCancel}
		a.mu.Lock()
		if previous := a.searches[key]; previous != nil {
			previous.cancel()
		}
		if a.searches == nil {
			a.searches = make(map[string]*searchEntry)
		}
		a.searches[key] = entry
		a.mu.Unlock()
		defer func() {
			searchCancel()
			a.mu.Lock()
			if a.searches[key] == entry {
				delete(a.searches, key)
			}
			a.mu.Unlock()
		}()
		result, err := a.backend.SearchFiles(searchCtx, request.WorktreeID, fsx.SearchOptions{
			Query: request.Query, CaseSensitive: request.CaseSensitive,
			WholeWord: request.WholeWord, Regex: request.Regex,
			Include: request.Include, Exclude: request.Exclude,
			Limit: request.Limit, MaxFiles: request.MaxFiles,
		})
		if err != nil {
			if errors.Is(err, fsx.ErrInvalidArgument) {
				return nil, protocol.Errorf(protocol.ErrInvalidQuery, err.Error())
			}
			return nil, hostRPCError(err)
		}
		matches := make([]protocol.FileSearchMatch, 0, len(result.Matches))
		for _, match := range result.Matches {
			matches = append(matches, protocol.FileSearchMatch{
				Path: match.Path, Line: match.Line, Column: match.Column, Text: match.Text,
			})
		}
		return protocol.FileSearchResult{
			Matches: matches, Truncated: result.Truncated,
			Cancelled: result.Cancelled, ScannedFiles: result.ScannedFiles,
		}, nil
	case protocol.MethodFileCancelSearch:
		var request protocol.FileSearchCancelParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.SearchID == "" {
			return nil, protocol.InvalidParamsError("invalid search cancel request")
		}
		key := request.WorktreeID + "\x00" + request.SearchID
		a.mu.Lock()
		entry := a.searches[key]
		delete(a.searches, key)
		a.mu.Unlock()
		if entry != nil {
			entry.cancel()
		}
		return protocol.FileSearchCancelResult{Cancelled: entry != nil}, nil
	case protocol.MethodFileReplace:
		var request protocol.FileReplaceParams
		if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
			return nil, protocol.InvalidParamsError("invalid file replace request")
		}
		if request.Regex {
			return nil, protocol.Errorf(protocol.ErrInvalidQuery, "regex replace is not supported")
		}
		result, err := a.backend.ReplaceFiles(ctx, request.WorktreeID, fsx.ReplaceOptions{
			Query: request.Query, Replacement: request.Replacement,
			CaseSensitive: request.CaseSensitive, WholeWord: request.WholeWord,
			Paths: request.Paths, Limit: request.Limit,
		})
		if err != nil {
			if errors.Is(err, fsx.ErrInvalidArgument) {
				return nil, protocol.Errorf(protocol.ErrInvalidQuery, err.Error())
			}
			return nil, hostRPCError(err)
		}
		entries := make([]protocol.FileReplaceEntry, 0, len(result.Results))
		for _, entry := range result.Results {
			entries = append(entries, protocol.FileReplaceEntry{
				Path: entry.Path, OK: entry.OK, Replacements: entry.Replacements,
				Code: entry.Code, Detail: entry.Detail,
			})
		}
		return protocol.FileReplaceResult{
			Files: result.Files, Replacements: result.Replacements,
			Results: entries, Truncated: result.Truncated,
		}, nil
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
	case protocol.MethodStorageInfo:
		return a.handleStorageInfo(ctx)
	case protocol.MethodStorageMove:
		var request protocol.StorageMoveParams
		if err := protocol.Decode(params, &request); err != nil {
			return nil, protocol.InvalidParamsError("invalid storage move request")
		}
		return a.handleStorageMove(ctx, request)
	case protocol.MethodStorageCleanup:
		return a.handleStorageCleanup()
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

func (a *Agent) handleGitPaths(ctx context.Context, params json.RawMessage, staged bool) (any, error) {
	var request protocol.GitPathsParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
		return nil, protocol.InvalidParamsError("invalid staging request")
	}
	if len(request.Targets) == 0 || len(request.Targets) > maxGitPathTargets {
		return nil, protocol.InvalidParamsError("invalid staging targets")
	}
	result, err := a.backend.GitSetPathsStaged(ctx, request.WorktreeID, toGitPathTargets(request.Targets), staged)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireGitBatch(result), nil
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

func fileWriteOptions(precondition, expectedETag string) (fsx.WriteOptions, bool) {
	switch precondition {
	case "", protocol.FileWriteOverwrite:
		return fsx.WriteOptions{Precondition: fsx.WriteUnconditional}, true
	case protocol.FileWriteCreate:
		return fsx.WriteOptions{Precondition: fsx.WriteCreate}, true
	case protocol.FileWriteMatch:
		if expectedETag == "" {
			return fsx.WriteOptions{}, false
		}
		return fsx.WriteOptions{Precondition: fsx.WriteMatch, ExpectedETag: expectedETag}, true
	default:
		return fsx.WriteOptions{}, false
	}
}

func fileKind(kind string) (fsx.Kind, bool) {
	switch kind {
	case "file":
		return fsx.KindFile, true
	case "directory":
		return fsx.KindDirectory, true
	default:
		return 0, false
	}
}

func toWireFileBatch(results []workspace.FileOpResult) protocol.FileBatchResult {
	entries := make([]protocol.FileMutationEntry, 0, len(results))
	for _, result := range results {
		entry := protocol.FileMutationEntry{
			Path: result.Path, From: result.From, To: result.To,
			OK: result.Err == nil, Skipped: result.Skipped,
		}
		if result.Err != nil {
			var rpc *protocol.RPCError
			if errors.As(hostRPCError(result.Err), &rpc) {
				entry.Detail = rpc.Message
				if rpc.Data != nil {
					entry.Code = rpc.Data.Code
				}
			}
		}
		entries = append(entries, entry)
	}
	return protocol.FileBatchResult{Results: entries}
}

func toWireTrashResult(value workspace.TrashResult) protocol.FileTrashResult {
	entries := make([]protocol.FileTrashEntry, 0, len(value.Entries))
	for _, entry := range value.Entries {
		entries = append(entries, protocol.FileTrashEntry{
			Path: entry.Path, Kind: entry.Kind,
			Restorable: entry.Restorable, Permanent: entry.Permanent,
		})
	}
	return protocol.FileTrashResult{
		OperationID:           value.OperationID,
		CreatedAtMillis:       value.CreatedAtMillis,
		Entries:               entries,
		Results:               toWireTrashItemResults(value.Results),
		PermanentFallbackUsed: value.PermanentFallbackUsed,
	}
}

func toWireTrashItemResults(results []workspace.TrashItemResult) []protocol.FileMutationEntry {
	entries := make([]protocol.FileMutationEntry, 0, len(results))
	for _, result := range results {
		entry := protocol.FileMutationEntry{Path: result.Path, OK: result.OK}
		if result.Err != nil {
			var rpc *protocol.RPCError
			if errors.As(hostRPCError(result.Err), &rpc) {
				entry.Detail = rpc.Message
				if rpc.Data != nil {
					entry.Code = rpc.Data.Code
				}
			}
		}
		entries = append(entries, entry)
	}
	return entries
}

func toWireTrashOperations(operations []workspace.TrashOperation) []protocol.FileTrashOperation {
	out := make([]protocol.FileTrashOperation, 0, len(operations))
	for _, operation := range operations {
		entries := make([]protocol.FileTrashEntry, 0, len(operation.Entries))
		for _, entry := range operation.Entries {
			entries = append(entries, protocol.FileTrashEntry{
				Path: entry.Path, Kind: entry.Kind,
				Restorable: entry.Restorable, Permanent: entry.Permanent,
			})
		}
		out = append(out, protocol.FileTrashOperation{
			OperationID:     operation.OperationID,
			CreatedAtMillis: operation.CreatedAtMillis,
			Entries:         entries,
		})
	}
	return out
}

func toWireGitStatus(status gitx.Status) protocol.GitStatusResult {
	result := protocol.GitStatusResult{
		Branch:       status.Branch.Branch,
		HeadOID:      status.Branch.HeadOID,
		Upstream:     status.Branch.Upstream,
		Ahead:        status.Branch.Ahead,
		Behind:       status.Branch.Behind,
		StatusLength: status.StatusLength,
		DidHitLimit:  status.LimitHit,
		Revision:     status.Revision,
		Staged:       []protocol.GitStatusEntry{},
		Unstaged:     []protocol.GitStatusEntry{},
		Untracked:    []protocol.GitStatusEntry{},
		Conflicted:   []protocol.GitStatusEntry{},
	}
	for _, entry := range status.Entries {
		wire := protocol.GitStatusEntry{
			Path: entry.Path, OldPath: entry.OldPath, Code: entry.Code,
			Area: string(entry.Area), Status: string(entry.Status),
			Additions: entry.Additions, Deletions: entry.Deletions, Binary: entry.Binary,
		}
		if entry.Area == gitx.AreaConflicted {
			wire.Status = "unmerged"
		}
		switch entry.Area {
		case gitx.AreaStaged:
			result.Staged = append(result.Staged, wire)
		case gitx.AreaUnstaged:
			result.Unstaged = append(result.Unstaged, wire)
		case gitx.AreaUntracked:
			result.Untracked = append(result.Untracked, wire)
		case gitx.AreaConflicted:
			result.Conflicted = append(result.Conflicted, wire)
		}
	}
	result.Clean = len(status.Entries) == 0
	return result
}

func toWireGitLog(page gitx.LogPage) protocol.GitLogResult {
	result := protocol.GitLogResult{
		Branch:   page.Branch,
		HeadOID:  page.HeadOID,
		Upstream: page.Upstream,
		Ahead:    page.Ahead,
		Behind:   page.Behind,
		Commits:  make([]protocol.GitLogEntry, 0, len(page.Commits)),
		HasMore:  page.HasMore,
		NextSkip: page.NextSkip,
	}
	for _, commit := range page.Commits {
		result.Commits = append(result.Commits, protocol.GitLogEntry{
			OID:         commit.OID,
			ShortOID:    commit.ShortOID,
			Parents:     commit.Parents,
			Author:      commit.Author,
			AuthorEmail: commit.AuthorEmail,
			AuthoredAt:  commit.AuthoredAt,
			Refs:        commit.Refs,
			Subject:     commit.Subject,
		})
	}
	return result
}

func toWireGitCommitDetail(detail gitx.CommitDetail) protocol.GitCommitDetailResult {
	files := make([]protocol.GitCommitFile, 0, len(detail.Files))
	for _, file := range detail.Files {
		files = append(files, protocol.GitCommitFile{
			Path:      file.Path,
			OldPath:   file.OldPath,
			Status:    string(file.Status),
			Additions: file.Additions,
			Deletions: file.Deletions,
			Binary:    file.Binary,
		})
	}
	return protocol.GitCommitDetailResult{
		OID:         detail.OID,
		ShortOID:    detail.ShortOID,
		Parents:     detail.Parents,
		Author:      detail.Author,
		AuthorEmail: detail.AuthorEmail,
		AuthoredAt:  detail.AuthoredAt,
		Subject:     detail.Subject,
		Body:        detail.Body,
		ParentOID:   detail.ParentOID,
		Files:       files,
		Additions:   detail.Additions,
		Deletions:   detail.Deletions,
		Truncated:   detail.Truncated,
	}
}

func toGitPathTargets(targets []protocol.GitPathTarget) []gitx.PathTarget {
	result := make([]gitx.PathTarget, 0, len(targets))
	for _, target := range targets {
		result = append(result, gitx.PathTarget{
			Path:       target.Path,
			OldPath:    target.OldPath,
			Area:       gitx.StatusArea(target.Area),
			Status:     gitx.ChangeStatus(target.Status),
			Conflicted: target.Conflicted,
		})
	}
	return result
}

func toWireGitBatch(batch gitx.BatchResult) protocol.GitBatchResult {
	outcomes := make([]protocol.GitPathOutcome, 0, len(batch.Outcomes))
	for _, outcome := range batch.Outcomes {
		outcomes = append(outcomes, protocol.GitPathOutcome{
			Path: outcome.Path, OldPath: outcome.OldPath,
			Outcome: string(outcome.Outcome), Reason: outcome.Reason,
		})
	}
	return protocol.GitBatchResult{
		Outcomes: outcomes,
		Applied:  batch.Applied,
		Skipped:  batch.Skipped,
		Failed:   batch.Failed,
	}
}

func toWireGitCommit(result gitx.CommitResult) protocol.GitCommitResult {
	return protocol.GitCommitResult{
		OID: result.OID, ShortOID: result.ShortOID,
		Subject: result.Subject, Files: result.Files,
	}
}

func toWireGitUpstream(result gitx.UpstreamResult) protocol.GitUpstreamResult {
	return protocol.GitUpstreamResult{
		Branch: result.Branch, Upstream: result.Upstream,
		Remote: result.Remote, RemoteBranch: result.RemoteBranch,
	}
}

func toWireGitIntegration(result gitx.IntegrationResult) protocol.GitIntegrationResult {
	return protocol.GitIntegrationResult{
		Conflict: result.Conflict,
		Files:    result.Files,
		HeadOID:  result.HeadOID,
	}
}

func chatAttachmentSnapshot(attachment session.ChatAttachment) protocol.ChatAttachmentSnapshot {
	return protocol.ChatAttachmentSnapshot{
		AttachmentID: attachment.AttachmentID, Name: attachment.Name, Mime: attachment.Mime,
		Size: attachment.Size, CreatedAt: attachment.CreatedAt,
	}
}

// hostRPCError maps a service error to a typed RPC error while keeping the
// original error available to the dispatcher's log line.
func hostRPCError(err error) error {
	rpc := mapHostRPCError(err)
	if rpc == nil {
		return nil
	}
	return &rpcErrorWithCause{rpc: rpc, cause: err}
}

type rpcErrorWithCause struct {
	rpc   *protocol.RPCError
	cause error
}

func (e *rpcErrorWithCause) Error() string { return e.rpc.Error() }

// Unwrap exposes the RPC error so errors.As(err, *protocol.RPCError) and the
// protocol connection's error encoder keep working unchanged.
func (e *rpcErrorWithCause) Unwrap() error { return e.rpc }

func mapHostRPCError(err error) *protocol.RPCError {
	var launch *session.LaunchError
	if errors.As(err, &launch) {
		return protocol.ErrorfWithDetails(protocol.ErrLaunchFailed, launchErrorMessage(launch), map[string]any{
			"stage": launch.Stage,
		})
	}
	var existing *protocol.RPCError
	if errors.As(err, &existing) {
		return existing
	}
	switch {
	case err == nil:
		return nil
	case errors.Is(err, bot.ErrNotFound), errors.Is(err, session.ErrBotNotFound):
		return protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
	case errors.Is(err, bot.ErrHarnessSwitchConfirmation):
		return protocol.Errorf(protocol.ErrBotHarnessConfirmRequired, "this bot has an active chat; confirm switching the agent to archive it and start a new chat")
	case errors.Is(err, bot.ErrChatStarting):
		return protocol.Errorf(protocol.ErrSessionStarting, "a chat is still starting; wait for it to finish or stop it, then try again")
	case errors.Is(err, bot.ErrProviderInvalid):
		message := strings.TrimPrefix(err.Error(), bot.ErrProviderInvalid.Error()+": ")
		if message == "" {
			message = err.Error()
		}
		return protocol.Errorf(protocol.ErrProviderInvalid, message)
	case errors.Is(err, bot.ErrWorkspaceChange):
		return protocol.Errorf(protocol.ErrBotConflict, "the workspace path cannot change after chats exist")
	case errors.Is(err, bot.ErrWorkspaceInUse), errors.Is(err, bot.ErrConflict):
		return protocol.Errorf(protocol.ErrBotConflict, "that workspace path is already used by another bot")
	case errors.Is(err, bot.ErrInvalidRequest):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())
	case errors.Is(err, bot.ErrSessionsUnavailable):
		return protocol.Errorf(protocol.ErrChatUnavailable, err.Error())
	case errors.Is(err, bot.ErrGroupActiveSessions):
		return protocol.Errorf(protocol.ErrGroupConflict, "group workspace still has active member sessions")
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
	case errors.Is(err, session.ErrChatUnavailable):
		return protocol.Errorf(protocol.ErrChatUnavailable, "chat is unavailable")
	case errors.Is(err, session.ErrNotChatSession):
		return protocol.Errorf(protocol.ErrNotChatSession, "session is not a chat")
	case errors.Is(err, session.ErrNotTerminalSession):
		return protocol.Errorf(protocol.ErrNotTerminalSession, "session is not a terminal")
	case errors.Is(err, session.ErrNotAgentSession):
		return protocol.Errorf(protocol.ErrNotAgentSession, "session is not an agent")
	case errors.Is(err, session.ErrAgentNotReady):
		return protocol.Errorf(protocol.ErrAgentNotReady, "agent is not ready for input")
	case errors.Is(err, session.ErrAgentNeedsInput):
		return protocol.Errorf(protocol.ErrAgentNeedsInput, "agent needs input first")
	case errors.Is(err, session.ErrChatRequestNotFound):
		return protocol.Errorf(protocol.ErrChatRequestNotFound, "chat request not found")
	case errors.Is(err, session.ErrChatRequestResolved):
		return protocol.Errorf(protocol.ErrChatRequestResolved, "chat request is already resolved")
	case errors.Is(err, session.ErrChatTurnNotActive):
		return protocol.Errorf(protocol.ErrChatTurnNotActive, "chat turn is not active")
	case errors.Is(err, session.ErrChatTurnActive):
		return protocol.Errorf(protocol.ErrChatTurnActive, "chat turn is already active")
	case errors.Is(err, session.ErrChatQueueNotFound):
		return protocol.Errorf(protocol.ErrChatQueueNotFound, "chat queue item not found")
	case errors.Is(err, session.ErrChatHandoffUnavailable):
		return protocol.Errorf(protocol.ErrChatHandoffUnavailable, err.Error())
	case errors.Is(err, session.ErrChatCommandsUnsupported):
		return protocol.Errorf(protocol.ErrChatCommandsUnsupported, err.Error())
	case errors.Is(err, session.ErrBackgroundTaskUnsupported):
		return protocol.Errorf(protocol.ErrChatBackgroundTaskUnsupported, err.Error())
	case errors.Is(err, session.ErrChatAttachmentNotFound):
		return protocol.Errorf(protocol.ErrChatAttachmentNotFound, "chat attachment not found")
	case errors.Is(err, session.ErrChatAttachmentUnsupported):
		return protocol.Errorf(protocol.ErrChatAttachmentUnsupported, err.Error())
	case errors.Is(err, session.ErrChatAttachmentInvalid):
		return protocol.Errorf(protocol.ErrChatAttachmentInvalid, err.Error())
	case errors.Is(err, session.ErrBridgeExited):
		return protocol.Errorf(protocol.ErrBridgeExited, "bridge exited")
	case errors.Is(err, session.ErrUnsupportedPermissionMode):
		return protocol.Errorf(protocol.ErrUnsupportedPermissionMode, err.Error())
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

	case errors.Is(err, workspace.ErrFileTooLarge), errors.Is(err, fsx.ErrTooLarge):
		return protocol.Errorf(protocol.ErrFileTooLarge, "file is too large")
	case errors.Is(err, fsx.ErrUploadNotFound):
		return protocol.Errorf(protocol.ErrUploadNotFound, "upload not found")
	case errors.Is(err, fsx.ErrUploadOffset):
		var offsetErr *fsx.UploadOffsetError
		if errors.As(err, &offsetErr) {
			return protocol.ErrorfWithDetails(protocol.ErrUploadOffset, offsetErr.Error(), map[string]any{
				"received": offsetErr.Received,
			})
		}
		return protocol.Errorf(protocol.ErrUploadOffset, "upload offset mismatch")
	case errors.Is(err, fsx.ErrUploadIncomplete):
		var incomplete *fsx.UploadIncompleteError
		if errors.As(err, &incomplete) {
			return protocol.ErrorfWithDetails(protocol.ErrUploadIncomplete, incomplete.Error(), map[string]any{
				"received": incomplete.Received,
				"size":     incomplete.Size,
			})
		}
		return protocol.Errorf(protocol.ErrUploadIncomplete, "upload is incomplete")
	case errors.Is(err, fsx.ErrUploadLimit):
		return protocol.Errorf(protocol.ErrUploadLimit, "too many active uploads")
	case errors.Is(err, workspace.ErrUnsupportedImage):
		return protocol.Errorf(protocol.ErrUnsupportedMedia, "unsupported image type")
	case errors.Is(err, fsx.ErrAlreadyExists):
		return protocol.Errorf(protocol.ErrAlreadyExists, "path already exists")
	case errors.Is(err, fsx.ErrNotEmpty):
		return protocol.Errorf(protocol.ErrNotEmpty, "directory is not empty")
	case errors.Is(err, fsx.ErrSymlink):
		return protocol.Errorf(protocol.ErrSymlinkUnsupported, "symlinks are not supported")
	case errors.Is(err, fsx.ErrCrossDevice):
		return protocol.Errorf(protocol.ErrCrossDevice, "cross-device operation is not supported")
	case errors.Is(err, fsx.ErrWatchUnsupported):
		return protocol.Errorf(protocol.ErrWatchUnsupported, "file watching is unavailable")
	case errors.Is(err, fsx.ErrWatchLimit):
		return protocol.Errorf(protocol.ErrWatchLimit, "file watch limit reached")
	case errors.Is(err, trashx.ErrUnavailable):
		return protocol.Errorf(protocol.ErrTrashUnavailable, "the OS trash is unavailable")
	case errors.Is(err, trashx.ErrEntryMissing):
		return protocol.Errorf(protocol.ErrTrashEntryMissing, "the trash entry is missing")
	case errors.Is(err, trashx.ErrDestinationExists):
		return protocol.Errorf(protocol.ErrAlreadyExists, "restore destination already exists")
	case errors.Is(err, fsx.ErrChangedOnDisk):
		var conflict *fsx.ConflictError
		if errors.As(err, &conflict) {
			return protocol.ErrorfWithDetails(protocol.ErrFileChanged, "file changed on disk", map[string]any{
				"currentEtag": conflict.CurrentETag,
				"missing":     conflict.Missing,
			})
		}
		return protocol.Errorf(protocol.ErrFileChanged, "file changed on disk")

	case errors.Is(err, hostfs.ErrPathNotFound), errors.Is(err, workspace.ErrPathNotFound),
		errors.Is(err, fsx.ErrNotFound):
		return protocol.Errorf(protocol.ErrPathNotFound, "path not found")
	case errors.Is(err, hostfs.ErrNotDirectory), errors.Is(err, workspace.ErrNotDirectory),
		errors.Is(err, fsx.ErrNotDir):
		return protocol.Errorf(protocol.ErrNotDirectory, "path is not a directory")
	case errors.Is(err, fsx.ErrNotFile):
		return protocol.Errorf(protocol.ErrNotAFile, "path is not a file")
	case errors.Is(err, fsx.ErrPermission):
		return protocol.Errorf(protocol.ErrForbidden, "permission denied")
	case errors.Is(err, fsx.ErrOutsideWorkspace), errors.Is(err, fsx.ErrInvalidArgument):
		return protocol.Errorf(protocol.ErrInvalidRequest, "invalid file path")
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
	case errors.Is(err, workspace.ErrWorktreeNotMerged):
		return protocol.Errorf(protocol.ErrWorktreeNotMerged, "worktree branch is not merged")
	case errors.Is(err, workspace.ErrWorktreeDirty):
		return protocol.Errorf(protocol.ErrWorktreeDirty, "worktree has uncommitted changes")
	case errors.Is(err, workspace.ErrWorktreeInUse):
		return protocol.Errorf(protocol.ErrWorktreeInUse, "worktree has active sessions")
	case errors.Is(err, workspace.ErrInvalidRequest):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())

	case errors.Is(err, gitx.ErrNotRepository):
		return protocol.Errorf(protocol.ErrRepoNotGit, "path is not a git repository")
	case errors.Is(err, gitx.ErrNotFound):
		return protocol.Errorf(protocol.ErrRevisionNotFound, "revision not found")
	case errors.Is(err, gitx.ErrRefNotFound):
		return protocol.Errorf(protocol.ErrRevisionNotFound, "revision not found")
	case errors.Is(err, gitx.ErrStaleStatus):
		return protocol.Errorf(protocol.ErrStaleGitStatus, "worktree changed since the snapshot")
	case errors.Is(err, gitx.ErrUnresolved):
		return protocol.Errorf(protocol.ErrUnresolvedConflicts, "conflicts must be resolved first")
	case errors.Is(err, gitx.ErrNothingToCommit):
		return protocol.Errorf(protocol.ErrNothingToCommit, "there are no staged changes to commit")
	case errors.Is(err, gitx.ErrNoUpstream):
		return protocol.Errorf(protocol.ErrNoUpstream, "the branch has no upstream")
	case errors.Is(err, gitx.ErrNoRemote):
		return protocol.Errorf(protocol.ErrNoRemote, "no remote is configured")
	case errors.Is(err, gitx.ErrNonFastForward):
		return protocol.Errorf(protocol.ErrNonFastForward, "the branch has diverged from its upstream")
	case errors.Is(err, gitx.ErrNoOperation):
		return protocol.Errorf(protocol.ErrNoGitOperation, "no Git operation is in progress")
	case errors.Is(err, gitx.ErrAuth):
		return protocol.Errorf(protocol.ErrGitAuthRequired, err.Error())
	case errors.Is(err, gitx.ErrProxy):
		return protocol.Errorf(protocol.ErrGitProxyFailed, err.Error())
	case errors.Is(err, gitx.ErrNetwork):
		return protocol.Errorf(protocol.ErrGitNetworkFailed, err.Error())
	case errors.Is(err, gitx.ErrGitUnavailable):
		return protocol.Errorf(protocol.ErrHostUnsupported, "git is unavailable on this host")
	case errors.Is(err, gitx.ErrIndexLocked):
		return protocol.Errorf(protocol.ErrIndexLocked, "the Git index is locked")
	case errors.Is(err, gitx.ErrInvalidArgument):
		return protocol.Errorf(protocol.ErrInvalidRequest, err.Error())

	case errors.Is(err, context.DeadlineExceeded):
		return protocol.RetryableErrorf(protocol.ErrHostTimeout, "host operation timed out")
	case errors.Is(err, context.Canceled):
		return protocol.Errorf(protocol.ErrStreamCanceled, "operation canceled")
	case errors.Is(err, execx.ErrTimeout):
		// A read command such as `git status` can exhaust its class budget on
		// slow network mounts; report that instead of a generic internal error.
		return protocol.RetryableErrorf(protocol.ErrHostTimeout, "the Git command timed out")
	case errors.Is(err, execx.ErrCanceled):
		return protocol.Errorf(protocol.ErrStreamCanceled, "operation canceled")
	}
	var workspaceErr *bot.GroupWorkspaceError
	if errors.As(err, &workspaceErr) {
		return groupWorkspaceRPCError(workspaceErr)
	}
	var gitErr *gitx.CommandError
	if errors.As(err, &gitErr) {
		return protocol.Errorf(protocol.ErrGitFailed, gitErr.Error())
	}
	if rpc, ok := filesystemRPCError(err); ok {
		return rpc
	}
	return unknownHostRPCError(err)
}

// launchErrorMessage keeps the failure stage but adds the underlying cause so
// the New Session dialog can show why a spawn failed. The full message is
// already stored on the failed session record; this only shortens it for the
// transient RPC error.
func launchErrorMessage(launch *session.LaunchError) string {
	message := fmt.Sprintf("session launch failed at %s", launch.Stage)
	if launch.Err == nil {
		return message
	}
	detail := launch.Err.Error()
	const maxDetail = 400
	if runes := []rune(detail); len(runes) > maxDetail {
		detail = string(runes[:maxDetail]) + "…"
	}
	return message + ": " + detail
}

const (
	maxHostErrorCauseRunes = 300

	fsCategoryPathBusy       = "path_busy"
	fsCategoryForbidden      = "forbidden"
	fsCategoryStorageNoSpace = "storage_no_space"
	fsCategoryNotFound       = "not_found"
	fsCategoryUnknown        = "unknown"
)

func (a *Agent) logRPCError(method string, err error) {
	if a.logger == nil || err == nil {
		return
	}
	code := ""
	message := err.Error()
	details := ""
	full := err.Error()
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) {
		message = rpc.Message
		if rpc.Data != nil {
			code = rpc.Data.Code
			if len(rpc.Data.Details) > 0 {
				details = string(rpc.Data.Details)
			}
		} else if rpc.Code != 0 {
			code = rpcCodeLabel(rpc.Code)
		}
	}
	var withCause *rpcErrorWithCause
	if errors.As(err, &withCause) && withCause.cause != nil {
		full = withCause.cause.Error()
	}
	attrs := []any{"method", method, "code", code, "message", message, "error", full}
	if a.identity.HostID != "" {
		attrs = append(attrs, "hostId", a.identity.HostID)
	}
	if details != "" {
		attrs = append(attrs, "details", details)
	}
	if code == "" || code == protocol.ErrInternal || code == protocol.ErrProtocol {
		a.logger.Error("host rpc error", attrs...)
		return
	}
	a.logger.Warn("host rpc error", attrs...)
}

func rpcCodeLabel(code int) string {
	switch code {
	case protocol.CodeParseError:
		return "parse_error"
	case protocol.CodeInvalidRequest:
		return protocol.ErrInvalidRequest
	case protocol.CodeMethodNotFound:
		return "method_not_found"
	case protocol.CodeInvalidParams:
		return "invalid_params"
	case protocol.CodeInternalError:
		return protocol.ErrInternal
	default:
		return fmt.Sprintf("rpc_%d", code)
	}
}

func groupWorkspaceRPCError(workspaceErr *bot.GroupWorkspaceError) *protocol.RPCError {
	operation := strings.TrimSpace(workspaceErr.Operation)
	if operation == "" {
		operation = "group workspace folder operation failed"
	}
	path := strings.TrimSpace(workspaceErr.Path)
	details := map[string]any{"operation": operation}
	if path != "" {
		details["path"] = path
	}
	if category, ok := classifyFilesystemError(workspaceErr.Err); ok {
		details["cause"] = category
		message := fmt.Sprintf("%s: %s", operation, filesystemCategoryMessage(category))
		if path != "" {
			message += " (" + path + ")"
		}
		return protocol.ErrorfWithDetails(filesystemErrorCode(category), message, details)
	}
	details["cause"] = fsCategoryUnknown
	message := operation
	if cause := sanitizeErrorCause(pathErrorCauseText(workspaceErr.Err)); cause != "" {
		message += ": " + cause
	}
	if path != "" {
		message += " (" + path + ")"
	}
	return protocol.ErrorfWithDetails(protocol.ErrInternal, message, details)
}

func filesystemRPCError(err error) (*protocol.RPCError, bool) {
	var pathErr *fs.PathError
	hasPath := errors.As(err, &pathErr)
	category, classified := classifyFilesystemError(err)
	if !hasPath && !classified {
		return nil, false
	}
	operation := ""
	path := ""
	if hasPath {
		for cursor := error(err); cursor != nil; {
			var current *fs.PathError
			if !errors.As(cursor, &current) {
				break
			}
			if operation == "" && current.Op != "" {
				operation = current.Op
			}
			if current.Path != "" {
				path = current.Path
			}
			if current.Err == nil {
				break
			}
			cursor = current.Err
		}
		path = displaySafePath(path)
	}
	if operation == "" {
		operation = "filesystem operation"
	}
	details := map[string]any{"operation": operation}
	if path != "" {
		details["path"] = path
	}
	if classified {
		details["cause"] = category
		message := fmt.Sprintf("%s failed: %s", operation, filesystemCategoryMessage(category))
		if path != "" {
			message += " (" + path + ")"
		}
		return protocol.ErrorfWithDetails(filesystemErrorCode(category), message, details), true
	}
	details["cause"] = fsCategoryUnknown
	message := fmt.Sprintf("%s failed", operation)
	if cause := sanitizeErrorCause(pathErrorCauseText(err)); cause != "" {
		message += ": " + cause
	}
	if path != "" {
		message += " (" + path + ")"
	}
	return protocol.ErrorfWithDetails(protocol.ErrInternal, message, details), true
}

func unknownHostRPCError(err error) *protocol.RPCError {
	message := "unexpected host error"
	if cause := sanitizeErrorCause(err.Error()); cause != "" {
		message += ": " + cause
	}
	return protocol.ErrorfWithDetails(protocol.ErrInternal, message, map[string]any{
		"cause": fsCategoryUnknown,
	})
}

func classifyFilesystemError(err error) (string, bool) {
	if err == nil {
		return "", false
	}
	if category, ok := platformFilesystemCategory(err); ok {
		return category, true
	}
	switch {
	case errors.Is(err, fs.ErrPermission):
		return fsCategoryForbidden, true
	case errors.Is(err, fs.ErrNotExist):
		return fsCategoryNotFound, true
	}
	return "", false
}

func filesystemErrorCode(category string) string {
	switch category {
	case fsCategoryPathBusy:
		return fsCategoryPathBusy
	case fsCategoryForbidden:
		return protocol.ErrForbidden
	case fsCategoryStorageNoSpace:
		return protocol.ErrStorageNoSpace
	case fsCategoryNotFound:
		return protocol.ErrNotFound
	default:
		return protocol.ErrInternal
	}
}

func filesystemCategoryMessage(category string) string {
	switch category {
	case fsCategoryPathBusy:
		return "the folder or a file in it is in use"
	case fsCategoryForbidden:
		return "permission denied"
	case fsCategoryStorageNoSpace:
		return "not enough disk space"
	case fsCategoryNotFound:
		return "the path was not found"
	default:
		return "filesystem operation failed"
	}
}

// windowsFilesystemCategory maps Win32 error numbers to a filesystem category
// so platform-neutral tests can cover the Windows table.
func windowsFilesystemCategory(errno uint32) (string, bool) {
	switch errno {
	case 32, 33, 145: // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_DIR_NOT_EMPTY
		return fsCategoryPathBusy, true
	case 5: // ERROR_ACCESS_DENIED
		return fsCategoryForbidden, true
	case 112: // ERROR_DISK_FULL
		return fsCategoryStorageNoSpace, true
	case 2, 3: // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND
		return fsCategoryNotFound, true
	}
	return "", false
}

func pathErrorCauseText(err error) string {
	for err != nil {
		var pathErr *fs.PathError
		if !errors.As(err, &pathErr) {
			break
		}
		if pathErr.Err == nil {
			return ""
		}
		err = pathErr.Err
	}
	if err == nil {
		return ""
	}
	return err.Error()
}

func sanitizeErrorCause(message string) string {
	message = strings.TrimSpace(message)
	if idx := strings.IndexAny(message, "\r\n"); idx >= 0 {
		message = strings.TrimSpace(message[:idx])
	}
	if message == "" {
		return ""
	}
	runes := []rune(message)
	if len(runes) > maxHostErrorCauseRunes {
		return string(runes[:maxHostErrorCauseRunes]) + "…"
	}
	return message
}

// displaySafePath keeps the part of a path below the bots folder; paths
// outside it fall back to the base name so absolute home paths never leak.
func displaySafePath(path string) string {
	clean := filepath.Clean(path)
	if clean == "" || clean == "." {
		return ""
	}
	slash := filepath.ToSlash(clean)
	if filepath.IsAbs(clean) {
		const marker = "/bots/"
		if idx := strings.LastIndex(slash, marker); idx >= 0 {
			suffix := slash[idx+len(marker):]
			if suffix != "" && suffix != ".." && !strings.HasPrefix(suffix, "../") {
				return suffix
			}
		}
		return filepath.Base(clean)
	}
	if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return ""
	}
	return slash
}

func createsSessionMethod(method string) bool {
	switch method {
	case protocol.MethodSessionCreate, protocol.MethodBotChatHome, protocol.MethodBotChatFresh,
		protocol.MethodGroupMemberSession:
		return true
	default:
		return false
	}
}
