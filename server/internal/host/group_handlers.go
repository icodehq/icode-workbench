package host

import (
	"context"
	"errors"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func (a *Agent) groupBotService() (*bot.Service, error) {
	if a.bot == nil {
		return nil, protocol.Errorf(protocol.ErrHostUnsupported, "group rooms are unavailable on this host")
	}
	return a.bot, nil
}

func (a *Agent) handleGroupWorkspaceCreate(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupWorkspaceCreateParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid group workspace create request")
	}
	service, err := a.groupBotService()
	if err != nil {
		return nil, err
	}
	rec, err := service.CreateGroupWorkspace(ctx, request.GroupID, request.Name, request.Folder)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return protocol.GroupWorkspaceSnapshot{
		GroupID: rec.ID, Name: rec.Name, Folder: rec.Folder,
		WorkspacePath: rec.WorkspacePath, CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}, nil
}

func (a *Agent) handleGroupWorkspaceDelete(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupWorkspaceDeleteParams
	if err := protocol.Decode(params, &request); err != nil || strings.TrimSpace(request.GroupID) == "" {
		return nil, protocol.InvalidParamsError("invalid group workspace delete request")
	}
	service, err := a.groupBotService()
	if err != nil {
		return nil, err
	}
	if err := service.DeleteGroupWorkspace(ctx, request.GroupID); err != nil {
		if errors.Is(err, bot.ErrNotFound) {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return nil, hostRPCError(err)
	}
	return map[string]any{"ok": true}, nil
}

func (a *Agent) handleGroupMemberSession(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupMemberSessionParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || strings.TrimSpace(request.BotID) == "" {
		return nil, protocol.InvalidParamsError("invalid group member session request")
	}
	service, err := a.groupBotService()
	if err != nil {
		return nil, err
	}
	resume := true
	if request.Resume != nil {
		resume = *request.Resume
	}
	snapshot, err := service.EnsureGroupSeatSession(ctx, strings.TrimSpace(request.GroupID),
		strings.TrimSpace(request.BotID), request.Title, request.RoomName, resume)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireSession(snapshot), nil
}

func (a *Agent) handleGroupMemberClose(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupMemberCloseParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || strings.TrimSpace(request.BotID) == "" {
		return nil, protocol.InvalidParamsError("invalid group member close request")
	}
	service, err := a.groupBotService()
	if err != nil {
		return nil, err
	}
	if _, err := service.Get(ctx, strings.TrimSpace(request.BotID)); err != nil {
		if errors.Is(err, bot.ErrNotFound) {
			return protocol.GroupMemberCloseResult{Removed: 0}, nil
		}
		return nil, hostRPCError(err)
	}
	if a.store == nil || a.service == nil {
		return nil, protocol.Errorf(protocol.ErrHostUnsupported, "group member close is unavailable")
	}
	seats, err := a.store.Sessions().ListByBotGroup(ctx, strings.TrimSpace(request.BotID), strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, hostRPCError(err)
	}
	removed := 0
	for _, seat := range seats {
		if seat.State.Active() {
			if _, stopErr := a.service.Stop(ctx, seat.ID); stopErr != nil &&
				!errors.Is(stopErr, session.ErrSessionNotFound) &&
				!errors.Is(stopErr, session.ErrSessionStarting) &&
				!errors.Is(stopErr, session.ErrChatUnavailable) {
				return nil, hostRPCError(stopErr)
			}
		}
		if request.KeepHistory {
			// Former seats stay as read-only history; they are no longer live.
			continue
		}
		if _, removeErr := a.service.Remove(ctx, seat.ID); removeErr != nil {
			if errors.Is(removeErr, session.ErrSessionNotFound) {
				removed++
				continue
			}
			return nil, hostRPCError(removeErr)
		}
		removed++
	}
	return protocol.GroupMemberCloseResult{Removed: removed}, nil
}

func (a *Agent) groupSeatWorkspace(ctx context.Context, sessionID string) (string, error) {
	if a.store == nil || a.bot == nil {
		return "", protocol.Errorf(protocol.ErrHostUnsupported, "group workspace is unavailable")
	}
	rec, err := a.store.Sessions().Get(ctx, sessionID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return "", protocol.Errorf(protocol.ErrSessionNotFound, "session not found")
		}
		return "", hostRPCError(err)
	}
	if rec.GroupID == "" {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, "session is not a group seat")
	}
	path, err := a.bot.GroupSeatWorkspace(ctx, rec.GroupID, rec.BotID)
	if err != nil {
		if errors.Is(err, bot.ErrNotFound) {
			return "", protocol.Errorf(protocol.ErrBotNotFound, "bot not found")
		}
		return "", hostRPCError(err)
	}
	return path, nil
}

func (a *Agent) handleGroupMemberTurnFiles(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupMemberTurnFilesParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || strings.TrimSpace(request.SessionID) == "" ||
		strings.TrimSpace(request.TurnID) == "" {
		return nil, protocol.InvalidParamsError("invalid group turn files request")
	}
	key := groupSnapshotKey(strings.TrimSpace(request.SessionID), strings.TrimSpace(request.TurnID))
	snapshot, ok := a.groupSnapshots.get(key)
	if !ok {
		return protocol.GroupMemberTurnFilesResult{Files: []protocol.GroupTurnFile{}}, nil
	}
	files := diffGroupTurnFiles(snapshot)
	if files == nil {
		files = []protocol.GroupTurnFile{}
	}
	return protocol.GroupMemberTurnFilesResult{Files: files}, nil
}

func (a *Agent) openGroupFiles(ctx context.Context, groupID string) (*fsx.Workspace, error) {
	service, err := a.groupBotService()
	if err != nil {
		return nil, err
	}
	rec, err := service.GroupWorkspace(ctx, groupID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) || errors.Is(err, bot.ErrNotFound) {
			return nil, protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return nil, hostRPCError(err)
	}
	if a.workspace == nil {
		return nil, protocol.Errorf(protocol.ErrInternal, "file service is unavailable")
	}
	handle, err := a.workspace.OpenFileRoot(rec.WorkspacePath)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return handle, nil
}

func (a *Agent) handleGroupFileList(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupFileListParams
	if err := protocol.Decode(params, &request); err != nil || strings.TrimSpace(request.GroupID) == "" {
		return nil, protocol.InvalidParamsError("invalid group file list request")
	}
	handle, err := a.openGroupFiles(ctx, strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	listing, err := handle.ListPage(ctx, request.Path, fsx.ListOptions{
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
}

func (a *Agent) handleGroupFileRead(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupFileReadParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid group file read request")
	}
	handle, err := a.openGroupFiles(ctx, strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	content, err := handle.Read(ctx, request.Path)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireFileContent(content), nil
}

func (a *Agent) handleGroupFilePreview(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupFilePreviewParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid group file preview request")
	}
	kind := imagex.KindForPath(request.Path)
	if !imagex.IsRaster(kind) {
		return nil, protocol.Errorf(protocol.ErrUnsupportedMedia, "unsupported image type")
	}
	handle, err := a.openGroupFiles(ctx, strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	content, err := handle.ReadLimited(ctx, request.Path, imagex.MaxPreviewBytes)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if content.TooLarge {
		return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file is too large to preview")
	}
	if !imagex.Validate(kind, content.Data) {
		return nil, protocol.Errorf(protocol.ErrUnsupportedMedia, "unsupported image type")
	}
	return protocol.FilePreviewResult{
		Path:    content.Path,
		DataB64: protocol.EncodeBase64(content.Data),
		Size:    content.Size,
		ETag:    content.ETag,
	}, nil
}

func (a *Agent) handleGroupFileStat(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupFileStatParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid group file stat request")
	}
	handle, err := a.openGroupFiles(ctx, strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	stat, err := handle.Stat(ctx, request.Path)
	if err != nil {
		return nil, hostRPCError(err)
	}
	return toWireFileStat(stat), nil
}

func (a *Agent) handleGroupFileRange(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupFileRangeParams
	if err := protocol.Decode(params, &request); err != nil ||
		strings.TrimSpace(request.GroupID) == "" || request.Path == "" ||
		request.Offset < 0 || request.Length <= 0 ||
		request.Length > protocol.MaxFileRangeBytes {
		return nil, protocol.InvalidParamsError("invalid group file range request")
	}
	handle, err := a.openGroupFiles(ctx, strings.TrimSpace(request.GroupID))
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	fileRange, err := handle.ReadRange(ctx, request.Path, request.Offset, request.Length)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if int64(len(fileRange.Data)) > protocol.MaxFileRangeBytes {
		return nil, protocol.Errorf(protocol.ErrFileTooLarge, "file range is too large")
	}
	return toWireFileRange(fileRange), nil
}
