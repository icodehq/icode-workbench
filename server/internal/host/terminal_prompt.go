package host

import (
	"context"
	"encoding/json"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (a *Agent) handleSessionTerminalPrompt(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.SessionTerminalPromptParams
	if err := protocol.Decode(params, &request); err != nil || request.SessionID == "" {
		return nil, protocol.InvalidParamsError("invalid terminal prompt request")
	}
	submit := true
	if request.Submit != nil {
		submit = *request.Submit
	}
	result, err := a.backend.SendTerminalPrompt(ctx, request.SessionID, request.Text, submit)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.SessionTerminalPromptResult{
		Status:    result.Status,
		Pasted:    result.Pasted,
		Submitted: result.Submitted,
		Reason:    result.Reason,
	}, nil
}
