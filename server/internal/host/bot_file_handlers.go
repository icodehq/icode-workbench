package host

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// openBotFiles resolves a Bot on this host and opens a confined fsx handle
// rooted at its workspace path. The Bot's workspace path is the only root the
// caller can reach; every path the caller passes is relative to it.
func (a *Agent) openBotFiles(ctx context.Context, botID string) (*fsx.Workspace, error) {
	service, err := a.botService()
	if err != nil {
		return nil, err
	}
	rec, err := service.Get(ctx, botID)
	if err != nil {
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

func (a *Agent) handleBotFileList(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotFileListParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" {
		return nil, protocol.InvalidParamsError("invalid bot file list request")
	}
	handle, err := a.openBotFiles(ctx, request.BotID)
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

func (a *Agent) handleBotFileRead(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotFileReadParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid bot file read request")
	}
	handle, err := a.openBotFiles(ctx, request.BotID)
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

func (a *Agent) handleBotFilePreview(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotFilePreviewParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid bot file preview request")
	}
	kind := imagex.KindForPath(request.Path)
	if !imagex.IsRaster(kind) {
		return nil, protocol.Errorf(protocol.ErrUnsupportedMedia, "unsupported image type")
	}
	handle, err := a.openBotFiles(ctx, request.BotID)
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

func (a *Agent) handleBotFileStat(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotFileStatParams
	if err := protocol.Decode(params, &request); err != nil || request.BotID == "" || request.Path == "" {
		return nil, protocol.InvalidParamsError("invalid bot file stat request")
	}
	handle, err := a.openBotFiles(ctx, request.BotID)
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

func (a *Agent) handleBotFileRange(ctx context.Context, params []byte) (any, error) {
	var request protocol.BotFileRangeParams
	if err := protocol.Decode(params, &request); err != nil ||
		request.BotID == "" || request.Path == "" ||
		request.Offset < 0 || request.Length <= 0 ||
		request.Length > protocol.MaxFileRangeBytes {
		return nil, protocol.InvalidParamsError("invalid bot file range request")
	}
	handle, err := a.openBotFiles(ctx, request.BotID)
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
