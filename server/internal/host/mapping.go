package host

import (
	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func toWireSession(value session.Snapshot) protocol.SessionSnapshot {
	return protocol.SessionSnapshot{
		ID: value.ID, WorktreeID: value.WorktreeID, Title: value.Title,
		Harness: value.Harness, ProviderID: value.ProviderID,
		ApprovalMode: value.ApprovalMode,
		State:        string(value.State), IncarnationID: value.IncarnationID,
		ExitCode: value.ExitCode, ExitRequested: value.ExitRequested,
		Error: toWireError(value.Error), ResumeAvailable: value.ResumeAvailable,
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
		Activity: toWireActivity(value.Activity),
	}
}

func toWireRepo(value workspace.Repository) protocol.RepoSnapshot {
	return protocol.RepoSnapshot{
		ID: value.ID, Path: value.Path, Name: value.Name,
		DefaultBranch: value.DefaultBranch, Available: value.Available,
		Problem: value.Problem, CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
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
		State: string(value.State), Unread: value.Unread, Since: value.Since,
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
