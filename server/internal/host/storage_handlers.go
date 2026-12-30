package host

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/storage"
)

func (a *Agent) storageLocation() (storage.Location, error) {
	worktreeRoot := a.opts.WorktreeRoot
	if worktreeRoot == "" {
		worktreeRoot = storage.DefaultWorktreeRoot(a.opts.DataDir)
	}
	from := storage.Location{DataDir: a.opts.DataDir, WorktreeRoot: worktreeRoot}
	if a.opts.LocationFile == "" {
		return from, nil
	}
	return storage.ResolveLocation(from.DataDir, from.WorktreeRoot, a.opts.LocationFile)
}

func (a *Agent) handleStorageInfo(ctx context.Context) (any, error) {
	location, err := a.storageLocation()
	if err != nil {
		return nil, storageRPCError(err)
	}
	usage, err := storage.HostDataUsage(ctx, location.DataDir, location.WorktreeRoot)
	if err != nil {
		return nil, storageRPCError(err)
	}
	free, _ := storage.AvailableBytes(location.DataDir)
	active := 0
	if a.service != nil {
		sessions, listErr := a.service.List(ctx, "")
		if listErr != nil {
			return nil, hostRPCError(listErr)
		}
		for _, snapshot := range sessions {
			if snapshot.State == session.StateLive || snapshot.State == session.StateStarting {
				active++
			}
		}
	}
	var old *protocol.StorageOld
	if location.Previous != nil {
		oldUsage, usageErr := storage.OldUsage(ctx, location)
		if usageErr == nil && oldUsage != nil {
			old = &protocol.StorageOld{
				DataDir: location.Previous.DataDir, WorktreeRoot: location.Previous.WorktreeRoot,
				SizeBytes: oldUsage.TotalBytes,
			}
		}
	}
	return protocol.StorageInfoResult{
		DataDir: location.DataDir, WorktreeRoot: location.WorktreeRoot,
		Platform: runtime.GOOS,
		Usage: protocol.StorageUsage{
			TotalBytes: usage.TotalBytes, HostBytes: usage.HostBytes, WorktreeBytes: usage.WorktreeBytes,
		},
		FreeBytes: free, Old: old, ActiveSessions: active,
		CanMove: a.opts.LocationFile != "",
	}, nil
}

func (a *Agent) handleStorageMove(ctx context.Context, request protocol.StorageMoveParams) (any, error) {
	if a.opts.LocationFile == "" {
		return nil, protocol.Errorf(protocol.ErrStorageUnavailable, "storage location is not configured for this host")
	}
	from, err := a.storageLocation()
	if err != nil {
		return nil, storageRPCError(err)
	}
	target := strings.TrimSpace(request.DataDir)
	if target == "" {
		return nil, protocol.Errorf(protocol.ErrStorageInvalidPath, "a destination directory is required")
	}
	to := storage.Location{DataDir: target, WorktreeRoot: storage.DefaultWorktreeRoot(target)}
	if err := storage.ValidateMove(from, to); err != nil {
		return nil, storageRPCError(err)
	}
	need, free, err := storage.CheckFreeSpace(ctx, from, to)
	if err != nil {
		if errors.Is(err, storage.ErrNoSpace) {
			return nil, protocol.Errorf(protocol.ErrStorageNoSpace,
				fmt.Sprintf("not enough free space: need %d bytes, have %d", need, free))
		}
		return nil, storageRPCError(err)
	}
	if err := a.stopSessionsForMove(ctx); err != nil {
		return nil, err
	}
	pending := storage.PendingMove{
		From: from, To: to, LocationFile: a.opts.LocationFile, RequestedAt: time.Now().UTC(),
	}
	if err := storage.SavePending(storage.PendingPath(a.opts.LocationFile), pending); err != nil {
		return nil, protocol.Errorf(protocol.ErrStorageMoveFailed, err.Error())
	}
	a.logger.Info("host data move requested", "from", from.DataDir, "to", to.DataDir)
	a.moveExit()
	return protocol.StorageMoveResult{
		DataDir: to.DataDir, WorktreeRoot: to.WorktreeRoot, Restarting: true,
	}, nil
}

func (a *Agent) handleStorageCleanup() (any, error) {
	if a.opts.LocationFile == "" {
		return nil, protocol.Errorf(protocol.ErrStorageUnavailable, "storage location is not configured for this host")
	}
	freed, err := storage.Cleanup(a.opts.LocationFile)
	if err != nil {
		return nil, storageRPCError(err)
	}
	return protocol.StorageCleanupResult{FreedBytes: freed}, nil
}

func (a *Agent) stopSessionsForMove(ctx context.Context) error {
	if a.service == nil {
		return nil
	}
	sessions, err := a.service.List(ctx, "")
	if err != nil {
		return hostRPCError(err)
	}
	for _, snapshot := range sessions {
		if snapshot.State != session.StateLive && snapshot.State != session.StateStarting {
			continue
		}
		if snapshot.State == session.StateStarting {
			// A launch normally becomes live quickly; give it a moment so the
			// stop does not race the PTY/bridge creation.
			deadline := time.Now().Add(5 * time.Second)
			for snapshot.State == session.StateStarting && time.Now().Before(deadline) {
				time.Sleep(100 * time.Millisecond)
				current, getErr := a.service.Get(ctx, snapshot.ID)
				if getErr != nil {
					return storageRPCError(fmt.Errorf("%w: %v", storage.ErrBusy, getErr))
				}
				snapshot = current
			}
		}
		if snapshot.State != session.StateLive && snapshot.State != session.StateStarting {
			continue
		}
		if _, stopErr := a.service.Stop(ctx, snapshot.ID); stopErr != nil {
			return protocol.Errorf(protocol.ErrStorageBusy,
				fmt.Sprintf("could not stop session %q: %v", snapshot.Title, stopErr))
		}
	}
	remaining, err := a.service.List(ctx, "")
	if err != nil {
		return hostRPCError(err)
	}
	for _, snapshot := range remaining {
		if snapshot.State == session.StateLive || snapshot.State == session.StateStarting {
			return protocol.Errorf(protocol.ErrStorageBusy,
				fmt.Sprintf("session %q is still running", snapshot.Title))
		}
	}
	// Explicit storage move is destructive: after stopping every session,
	// shut down the owner daemon slots so their registries and spools are
	// removed before the host data directory is copied.
	if a.owner != nil {
		if err := a.owner.StopAllSlots(ctx); err != nil {
			return protocol.Errorf(protocol.ErrStorageBusy,
				fmt.Sprintf("could not stop session owner slots: %v", err))
		}
	}
	return nil
}

func storageRPCError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, storage.ErrInvalidPath):
		return protocol.Errorf(protocol.ErrStorageInvalidPath, err.Error())
	case errors.Is(err, storage.ErrNotEmpty):
		return protocol.Errorf(protocol.ErrStorageNotEmpty, "the destination directory is not empty")
	case errors.Is(err, storage.ErrNoSpace):
		return protocol.Errorf(protocol.ErrStorageNoSpace, "not enough free space")
	case errors.Is(err, storage.ErrBusy):
		return protocol.Errorf(protocol.ErrStorageBusy, err.Error())
	case errors.Is(err, storage.ErrUnavailable):
		return protocol.Errorf(protocol.ErrStorageUnavailable, err.Error())
	default:
		return protocol.Errorf(protocol.ErrStorageMoveFailed, err.Error())
	}
}
