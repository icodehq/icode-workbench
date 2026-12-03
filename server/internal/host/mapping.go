package host

import (
	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func toWireSnapshot(value session.Snapshot) protocol.SessionSnapshot {
	out := protocol.SessionSnapshot{
		ID: value.ID, RepoID: value.RepoID, RepoPath: value.RepoPath,
		ProviderID: value.ProviderID, Harness: value.Harness,
		Worktree: protocol.Worktree{
			ID: value.Worktree.ID, Path: value.Worktree.Path,
			Branch: value.Worktree.Branch, BaseOID: value.Worktree.BaseOID,
		},
		State: string(value.State), IncarnationID: value.IncarnationID,
		ExitCode: value.ExitCode, ExitRequested: value.ExitRequested,
		Error: toWireError(value.Error), ResumeAvailable: value.ResumeAvailable,
		CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt,
		Activity: toWireActivity(value.Activity),
	}
	return out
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

func toWireLaunch(value session.LaunchResult) protocol.LaunchResult {
	return protocol.LaunchResult{
		Session:  toWireSnapshot(value.Session),
		Warnings: append([]string(nil), value.Warnings...),
	}
}

func toWireRemove(value session.RemoveResult) protocol.RemoveResult {
	return protocol.RemoveResult{
		SessionID: value.SessionID, WorktreeRemoved: value.WorktreeRemoved,
		BranchDeleted: value.BranchDeleted, BranchRetained: value.BranchRetained,
		BranchDeleteError:     toWireError(value.BranchDeleteError),
		DiscardedFiles:        value.DiscardedFiles,
		DiscardedFilesExact:   value.DiscardedFilesExact,
		DiscardedCommits:      value.DiscardedCommits,
		DiscardedCommitsExact: value.DiscardedCommitsExact,
	}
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
