package host

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/session"
)

// TerminalAttachment is the subset of session.Terminal the host agent uses.
type TerminalAttachment interface {
	Snapshot() []byte
	Truncated() bool
	DroppedBytes() int64
	Size() (uint16, uint16)
	Events() <-chan session.OutputEvent
	Done() <-chan struct{}
	ExitStatus() (code int, requested bool, ok bool)
	AcquireInput() error
	TakeoverInput() error
	ReleaseInput()
	Write([]byte) (int, error)
	Resize(cols, rows uint16) error
	Close() error
}

// Backend is the host runtime interface used by RPC handlers. The production
// implementation wraps *session.Service; tests can provide a fake.
type Backend interface {
	List(ctx context.Context) ([]session.Snapshot, error)
	Get(ctx context.Context, id string) (session.Snapshot, error)
	Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error)
	Stop(ctx context.Context, id string) (session.Snapshot, error)
	Resume(ctx context.Context, id string) (session.LaunchResult, error)
	Restart(ctx context.Context, id string) (session.LaunchResult, error)
	Remove(ctx context.Context, id string, opts session.RemoveOptions) (session.RemoveResult, error)
	Attach(ctx context.Context, id, clientID string) (TerminalAttachment, error)
	Subscribe(buffer int) (*session.Subscription, error)
}

type serviceBackend struct {
	service *session.Service
}

func (b serviceBackend) List(ctx context.Context) ([]session.Snapshot, error) {
	return b.service.List(ctx)
}

func (b serviceBackend) Get(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Get(ctx, id)
}

func (b serviceBackend) Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	return b.service.Create(ctx, req)
}

func (b serviceBackend) Stop(ctx context.Context, id string) (session.Snapshot, error) {
	return b.service.Stop(ctx, id)
}

func (b serviceBackend) Resume(ctx context.Context, id string) (session.LaunchResult, error) {
	return b.service.Resume(ctx, id)
}

func (b serviceBackend) Restart(ctx context.Context, id string) (session.LaunchResult, error) {
	return b.service.Restart(ctx, id)
}

func (b serviceBackend) Remove(ctx context.Context, id string, opts session.RemoveOptions) (session.RemoveResult, error) {
	return b.service.Remove(ctx, id, opts)
}

func (b serviceBackend) Attach(ctx context.Context, id, clientID string) (TerminalAttachment, error) {
	terminal, err := b.service.Attach(ctx, id, clientID)
	if err != nil {
		return nil, err
	}
	return terminal, nil
}

func (b serviceBackend) Subscribe(buffer int) (*session.Subscription, error) {
	return b.service.Subscribe(buffer)
}
