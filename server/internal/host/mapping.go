package host

import (
	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func toWireSession(value session.Snapshot) protocol.SessionSnapshot {
	return protocol.SessionSnapshot{
		ID: value.ID, WorktreeID: value.WorktreeID, BotID: value.BotID, GroupID: value.GroupID, BotHome: value.BotHome,
		Archived: value.Archived, Title: value.Title,
		Kind: string(value.Kind), Harness: value.Harness, ProviderID: value.ProviderID,
		ApprovalMode: value.ApprovalMode, PermissionMode: string(value.PermissionMode),
		Cwd: value.Cwd, State: string(value.State), IncarnationID: value.IncarnationID,
		ExitCode: value.ExitCode, ExitRequested: value.ExitRequested,
		Error: toWireError(value.Error), ResumeAvailable: value.ResumeAvailable,
		ExitedAt: value.ExitedAt, AttentionAcked: value.AttentionAcked,
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
		Activity: toWireActivity(value.Activity),
	}
}

func toWireRepo(value workspace.Repository) protocol.RepoSnapshot {
	snapshot := protocol.RepoSnapshot{
		ID: value.ID, Path: value.Path, Name: value.Name,
		DefaultBranch: value.DefaultBranch, Available: value.Available,
		Problem: value.Problem, CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
	}
	if value.Preparation != nil {
		snapshot.Preparation = &protocol.RepoPreparationSnapshot{
			State: value.Preparation.State, Phase: value.Preparation.Phase,
			Detail: value.Preparation.Detail, Error: value.Preparation.Error,
			Attempts: value.Preparation.Attempts,
		}
	}
	return snapshot
}

func toWireInspection(value workspace.Inspection) protocol.RepoInspection {
	candidates := make([]protocol.RepoPathCandidate, 0, len(value.Repositories))
	for _, candidate := range value.Repositories {
		candidates = append(candidates, protocol.RepoPathCandidate{
			Path: candidate.Path, DisplayName: candidate.DisplayName,
		})
	}
	return protocol.RepoInspection{
		Kind: value.Kind, Path: value.Path, Root: value.Root,
		CurrentBranch: value.CurrentBranch, HasCommit: value.HasCommit,
		Detached: value.Detached, Repositories: candidates,
		Identity: protocol.RepoIdentityState{
			Configured: value.Identity.Configured,
			Name:       value.Identity.Name,
			Email:      value.Identity.Email,
		},
		CanInitialize: value.CanInitialize, BlockedReason: value.BlockedReason,
	}
}

func toWireWorktree(value workspace.Worktree) protocol.WorktreeSnapshot {
	return protocol.WorktreeSnapshot{
		ID: value.ID, RepoID: value.RepoID, Kind: string(value.Kind),
		Path: value.Path, Branch: value.Branch, BaseRef: value.BaseRef,
		BaseOID: value.BaseOID, State: string(value.State),
		StateDetail: value.StateDetail, Locked: value.Locked,
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
	}
}

func toWireFileListing(value fsx.Listing) protocol.FileListing {
	entries := make([]protocol.FileEntry, 0, len(value.Entries))
	for _, entry := range value.Entries {
		entries = append(entries, protocol.FileEntry{
			Name: entry.Name, Path: entry.Path, Kind: entry.Kind.String(),
			Size: entry.Size, ModifiedAtMillis: entry.ModifiedAtMillis,
			Ignored: entry.Ignored,
		})
	}
	return protocol.FileListing{
		Path: value.Path, Entries: entries, Truncated: value.Truncated, Total: value.Total,
		Revision: value.Revision, Stale: value.Stale,
	}
}

func toWireFileStat(value fsx.Stat) protocol.FileStatResult {
	return protocol.FileStatResult{
		Path: value.Path, Kind: value.Kind.String(), Size: value.Size,
		ETag: value.ETag, ModifiedAtMillis: value.ModifiedAtMillis,
		ResolvedPath: value.ResolvedPath,
	}
}

func toWireFileRange(value fsx.FileRange) protocol.FileRangeResult {
	return protocol.FileRangeResult{
		Path: value.Path, Offset: value.Offset, Length: int64(len(value.Data)),
		Size: value.Size, ETag: value.ETag, EOF: value.EOF,
		DataB64: protocol.EncodeBase64(value.Data),
	}
}

func toWireFileContent(value fsx.Content) protocol.FileContent {
	content := protocol.FileContent{
		Path: value.Path, Size: value.Size, ETag: value.ETag,
		Binary: value.Binary, TooLarge: value.TooLarge,
		MissingTrailingNewline: value.MissingTrailingNewline,
	}
	if !value.Binary && !value.TooLarge {
		content.Data = string(value.Data)
	}
	return content
}

func toWireBranch(value workspace.Branch) protocol.BranchSnapshot {
	return protocol.BranchSnapshot{
		Name: value.Name, FullName: value.FullName, OID: value.OID,
		Head: value.Head, Local: value.Local,
	}
}

func toWireHarness(value HarnessInfo) protocol.HarnessSnapshot {
	def := value.Definition
	detection := value.Detection
	return protocol.HarnessSnapshot{
		ID: def.ID, Label: def.Label, Group: def.Group,
		Status: string(detection.Status), Reason: detection.Reason,
		Version: detection.Version,
		Capabilities: protocol.HarnessCapabilities{
			Hook: def.Capabilities.Hook, Program: def.Capabilities.Program,
			Title: def.Capabilities.Title, Plugin: def.Capabilities.Plugin,
			Chat:                   value.Chat,
			ChatPermissionModes:    append([]string(nil), value.ChatPermissionModes...),
			ChatSteer:              value.ChatSteer,
			ChatQuestions:          value.ChatQuestions,
			ChatImages:             value.ChatImages,
			ChatModels:             value.ChatModels,
			ChatCommands:           value.ChatCommands,
			ChatInstructions:       value.ChatInstructions,
			ResumeMode:             def.Capabilities.ResumeMode,
			TerminalTaskCompletion: def.Capabilities.TerminalTaskCompletion,
		},
	}
}

func toWireLaunch(value session.LaunchResult) protocol.SessionLaunchResult {
	return protocol.SessionLaunchResult{
		Session:  toWireSession(value.Session),
		Warnings: append([]string(nil), value.Warnings...),
	}
}

func toWireRemoveSession(value session.RemoveResult) protocol.RemoveSessionResult {
	return protocol.RemoveSessionResult{SessionID: value.SessionID}
}

func toWireRemoveWorktree(value workspace.RemoveWorktreeResult) protocol.RemoveWorktreeResult {
	return protocol.RemoveWorktreeResult{
		WorktreeID: value.WorktreeID, BranchDeleted: value.BranchDeleted,
		BranchDeleteError: value.BranchDeleteError,
	}
}

func toWireActivity(value activity.Summary) protocol.ActivitySummary {
	out := protocol.ActivitySummary{
		State: string(value.State), WorkingMode: string(value.WorkingMode),
		Unread: value.Unread, Since: value.Since,
		Source: string(value.Source), ToolName: cloneString(value.ToolName),
		Prompt: cloneString(value.Prompt), Message: cloneString(value.Message),
	}
	if value.Outcome != nil {
		v := string(*value.Outcome)
		out.Outcome = &v
	}
	if value.AttentionKind != nil {
		v := string(*value.AttentionKind)
		out.AttentionKind = &v
	}
	out.Subagents = make([]protocol.ActivitySubagent, 0, len(value.Subagents))
	for _, sub := range value.Subagents {
		item := protocol.ActivitySubagent{
			ID: sub.ID, Label: sub.Label, State: string(sub.State),
			ToolName: cloneString(sub.ToolName),
		}
		if sub.Kind != nil {
			v := string(*sub.Kind)
			item.Kind = &v
		}
		out.Subagents = append(out.Subagents, item)
	}
	return out
}

func toWireError(value *session.SessionError) *protocol.SessionError {
	if value == nil {
		return nil
	}
	return &protocol.SessionError{Code: value.Code, Message: value.Message}
}

func cloneString(value *string) *string {
	if value == nil {
		return nil
	}
	out := *value
	return &out
}

func toWireSSHStatus(value workspace.SSHStatus) protocol.SSHStatus {
	keys := make([]protocol.SSHKeyInfo, 0, len(value.Keys))
	for _, key := range value.Keys {
		keys = append(keys, protocol.SSHKeyInfo{
			Path: key.Path, Type: key.Type, Fingerprint: key.Fingerprint,
			PublicKey: key.PublicKey,
		})
	}
	return protocol.SSHStatus{
		SSHAvailable: value.SSHAvailable, KeygenAvailable: value.KeygenAvailable,
		KeyscanAvailable: value.KeyscanAvailable, AgentAvailable: value.AgentAvailable,
		AgentIdentities: value.AgentIdentities, Home: value.Home,
		KeyPath: value.KeyPath, KnownHostsPath: value.KnownHostsPath,
		KeyExists: value.KeyExists, Keys: keys,
		SSHPath: value.SSHPath, KeygenPath: value.KeygenPath, KeyscanPath: value.KeyscanPath,
	}
}

func toWireSSHTest(value workspace.SSHTestResult) protocol.SSHTestResult {
	fingerprints := make([]protocol.SSHFingerprint, 0, len(value.Fingerprints))
	for _, fingerprint := range value.Fingerprints {
		fingerprints = append(fingerprints, protocol.SSHFingerprint{
			Type: fingerprint.Type, Fingerprint: fingerprint.Fingerprint,
		})
	}
	return protocol.SSHTestResult{
		Status: value.Status, Host: value.Host, Port: value.Port,
		Fingerprints: fingerprints, Reason: value.Reason, Detail: value.Detail,
	}
}
