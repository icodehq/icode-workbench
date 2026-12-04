package host

import (
	"context"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	repoOperationRunning = "running"
	repoOperationDone    = "done"
	repoOperationFailed  = "failed"

	repoOperationTTL  = 10 * time.Minute
	maxRepoOperations = 3
)

type repoOperation struct {
	streamID  string
	operation string
	repoID    string
	state     string
	progress  *protocol.RepoProgress
	status    *protocol.RepoOperationStatus
	cancel    context.CancelFunc
	created   time.Time
	finished  time.Time
}

// operationRegistry owns the host-side lifetime of asynchronous repository
// operations. Progress is advisory; terminal status is retained briefly so the
// API can recover it if its stream drops.
type operationRegistry struct {
	mu  sync.Mutex
	ops map[string]*repoOperation
	now func() time.Time
}

func newOperationRegistry() *operationRegistry {
	return &operationRegistry{
		ops: make(map[string]*repoOperation),
		now: time.Now,
	}
}

func (r *operationRegistry) add(streamID, operation, repoID string) (*repoOperation, error) {
	if !protocol.ValidStreamID(streamID) {
		return nil, protocol.InvalidParamsError("invalid stream ID")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sweepLocked()
	if _, exists := r.ops[streamID]; exists {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "operation already exists")
	}
	clones, preparations := 0, 0
	for _, op := range r.ops {
		if op.state != repoOperationRunning {
			continue
		}
		if op.operation == "clone" {
			clones++
		} else {
			preparations++
		}
	}
	if clones >= maxRepoOperations {
		return nil, protocol.Errorf(protocol.ErrCloneBusy, "too many clone operations")
	}
	if preparations >= maxRepoOperations {
		return nil, protocol.Errorf(protocol.ErrHostBusy, "too many repository operations")
	}
	op := &repoOperation{
		streamID: streamID, operation: operation, repoID: repoID,
		state: repoOperationRunning, created: r.now(),
	}
	r.ops[streamID] = op
	return op, nil
}

func (r *operationRegistry) get(streamID string) (*repoOperation, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sweepLocked()
	op, ok := r.ops[streamID]
	return op, ok
}

func (r *operationRegistry) setCancel(streamID string, cancel context.CancelFunc) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if op := r.ops[streamID]; op != nil && op.state == repoOperationRunning {
		op.cancel = cancel
	}
}

func (r *operationRegistry) setProgress(streamID string, progress *protocol.RepoProgress) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if op := r.ops[streamID]; op != nil {
		op.progress = progress
	}
}

func (r *operationRegistry) finish(streamID string, status *protocol.RepoOperationStatus) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	op := r.ops[streamID]
	if op == nil || op.status != nil {
		return false
	}
	op.state = status.State
	op.status = status
	op.finished = r.now()
	return true
}

func (r *operationRegistry) progressFor(streamID string) *protocol.RepoProgress {
	r.mu.Lock()
	defer r.mu.Unlock()
	if op := r.ops[streamID]; op != nil {
		return op.progress
	}
	return nil
}

func (r *operationRegistry) cancelMonitor(streamID string) {
	r.mu.Lock()
	op := r.ops[streamID]
	var cancel context.CancelFunc
	if op != nil {
		cancel = op.cancel
		op.cancel = nil
	}
	r.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (r *operationRegistry) cancelAll() {
	r.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(r.ops))
	for _, op := range r.ops {
		if op.cancel != nil {
			cancels = append(cancels, op.cancel)
			op.cancel = nil
		}
	}
	r.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func (r *operationRegistry) sweepLocked() {
	now := r.now()
	for id, op := range r.ops {
		if op.state != repoOperationRunning && !op.finished.IsZero() &&
			now.Sub(op.finished) > repoOperationTTL {
			delete(r.ops, id)
		}
	}
}
