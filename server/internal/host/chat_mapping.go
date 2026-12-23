package host

import (
	"encoding/json"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func toWireChatHistory(page session.ChatHistoryPage) protocol.SessionChatHistoryResult {
	result := protocol.SessionChatHistoryResult{
		Turns:            make([]protocol.ChatTurnSnapshot, 0, len(page.Turns)),
		Items:            make([]protocol.ChatItemSnapshot, 0, len(page.Items)),
		Requests:         make([]protocol.ChatRequestSnapshot, 0, len(page.Requests)),
		HasMore:          page.HasMore,
		SupportsTaskStop: page.SupportsTaskStop,
	}
	for _, turn := range page.Turns {
		attachments, attachmentRefs := turnAttachments(turn.AttachmentsJSON)
		result.Turns = append(result.Turns, protocol.ChatTurnSnapshot{
			TurnID: turn.TurnID, State: turn.State, Prompt: turn.Prompt,
			Attachments: attachments, AttachmentRefs: attachmentRefs,
			StopReason: turn.StopReason, ErrorCode: turn.ErrorCode, ErrorMessage: turn.ErrorMessage,
			Usage: rawJSON(turn.UsageJSON), Origin: turn.Origin, OriginRef: turn.OriginRef,
			StartedAt: turn.StartedAt, EndedAt: turn.EndedAt,
		})
	}
	for _, item := range page.Items {
		result.Items = append(result.Items, protocol.ChatItemSnapshot{
			Ordinal: item.Ordinal, TurnID: item.TurnID, Kind: item.Kind, AgentID: item.AgentID,
			Payload: rawJSON(item.Payload), CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		})
	}
	for _, request := range page.Requests {
		result.Requests = append(result.Requests, protocol.ChatRequestSnapshot{
			RequestID: request.RequestID, TurnID: request.TurnID, Kind: request.Kind,
			State: request.State, Payload: rawJSON(request.Payload), Response: rawJSON(request.Response),
			CreatedAt: request.CreatedAt, ResolvedAt: request.ResolvedAt,
		})
	}
	if page.Streaming != nil {
		result.Streaming = &protocol.ChatStreamingSnapshot{
			TurnID: page.Streaming.TurnID, Text: page.Streaming.Text,
		}
	}
	return result
}

// turnAttachments reads both legacy name arrays and new attachment object
// arrays from a turn's stored JSON, keeping the names list for old clients.
func turnAttachments(value string) ([]string, []protocol.ChatTurnAttachmentSnapshot) {
	if value == "" {
		return nil, nil
	}
	var items []json.RawMessage
	if json.Unmarshal([]byte(value), &items) != nil {
		return nil, nil
	}
	var names []string
	var refs []protocol.ChatTurnAttachmentSnapshot
	for _, item := range items {
		var name string
		if json.Unmarshal(item, &name) == nil {
			if name != "" {
				names = append(names, name)
			}
			continue
		}
		var ref protocol.ChatTurnAttachmentSnapshot
		if json.Unmarshal(item, &ref) != nil || ref.AttachmentID == "" {
			continue
		}
		refs = append(refs, ref)
		if ref.Name != "" {
			names = append(names, ref.Name)
		}
	}
	return names, refs
}

func rawJSON(value string) json.RawMessage {
	if value == "" || !json.Valid([]byte(value)) {
		return nil
	}
	return json.RawMessage(value)
}

func toWireSubagentHistory(page session.ChatSubagentHistoryPage) protocol.SessionChatSubagentHistoryResult {
	result := protocol.SessionChatSubagentHistoryResult{
		Items:   make([]protocol.ChatItemSnapshot, 0, len(page.Items)),
		HasMore: page.HasMore,
	}
	for _, item := range page.Items {
		result.Items = append(result.Items, protocol.ChatItemSnapshot{
			Ordinal: item.Ordinal, TurnID: item.TurnID, Kind: item.Kind, AgentID: item.AgentID,
			Payload: rawJSON(item.Payload), CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		})
	}
	return result
}
