package host

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

type fileWatchBridge struct {
	watch      *workspace.FileWatch
	worktreeID string
	cancel     context.CancelFunc
}

func (a *Agent) startFileWatch(streamID string, params protocol.FileWatchParams) (protocol.FileWatchResult, error) {
	if !protocol.ValidStreamID(streamID) || params.WorktreeID == "" {
		return protocol.FileWatchResult{}, protocol.InvalidParamsError("invalid file watch")
	}
	a.mu.Lock()
	_, subExists := a.subscriptions[streamID]
	_, terminalExists := a.terminals[streamID]
	_, watchExists := a.fileWatches[streamID]
	a.mu.Unlock()
	if subExists || terminalExists || watchExists {
		return protocol.FileWatchResult{}, protocol.Errorf(protocol.ErrInvalidRequest, "stream already exists")
	}
	conn := a.currentConn()
	if conn == nil {
		return protocol.FileWatchResult{}, protocol.Errorf(protocol.ErrAPIOffline, "control connection is unavailable")
	}
	watch, err := a.backend.WatchFiles(context.Background(), params.WorktreeID, params.Roots)
	if err != nil {
		return protocol.FileWatchResult{}, hostRPCError(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	bridge := &fileWatchBridge{watch: watch, worktreeID: params.WorktreeID, cancel: cancel}
	a.mu.Lock()
	if a.fileWatches == nil {
		a.fileWatches = make(map[string]*fileWatchBridge)
	}
	a.fileWatches[streamID] = bridge
	a.mu.Unlock()
	go a.runFileWatch(ctx, conn, streamID, bridge)
	return protocol.FileWatchResult{Mode: watch.Mode()}, nil
}

func (a *Agent) runFileWatch(ctx context.Context, conn *protocol.Conn, streamID string, bridge *fileWatchBridge) {
	defer a.removeFileWatch(streamID)
	defer bridge.watch.Close()
	var revision int64
	for {
		select {
		case <-ctx.Done():
			return
		case batch, ok := <-bridge.watch.Events():
			if !ok {
				return
			}
			revision += 1
			payload := protocol.FileWatchChanged{
				WorktreeID: bridge.worktreeID,
				Paths:      batch.Paths,
				Rescan:     batch.Rescan,
				Revision:   revision,
			}
			if err := conn.SendStream(ctx, streamID, protocol.StreamFileChanged, payload); err != nil {
				return
			}
		}
	}
}

func (a *Agent) updateFileWatchRoots(streamID string, roots []string) (protocol.FileWatchRootsResult, error) {
	a.mu.Lock()
	bridge := a.fileWatches[streamID]
	a.mu.Unlock()
	if bridge == nil {
		return protocol.FileWatchRootsResult{}, protocol.Errorf(protocol.ErrStreamNotFound, "file watch not found")
	}
	report, err := bridge.watch.UpdateRoots(roots)
	if err != nil {
		return protocol.FileWatchRootsResult{}, hostRPCError(err)
	}
	return protocol.FileWatchRootsResult{
		Bound: report.Bound, Missing: report.Missing, Dropped: report.Dropped,
	}, nil
}

func (a *Agent) removeFileWatch(streamID string) {
	a.mu.Lock()
	bridge := a.fileWatches[streamID]
	delete(a.fileWatches, streamID)
	a.mu.Unlock()
	if bridge != nil {
		bridge.cancel()
	}
}
