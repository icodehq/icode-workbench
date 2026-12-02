package execx

import (
	"context"
	"sync"
)

// Fake is a Runner for tests. Requests are recorded; Handler decides the
// result. RunStream is also implemented so streaming callers can be tested.
// A nil handler returns a zero result and no error.
type Fake struct {
	Handler       func(ctx context.Context, req Request) (Result, error)
	StreamHandler func(ctx context.Context, req Request, handlers StreamHandlers) (StreamResult, error)

	mu       sync.Mutex
	requests []Request
}

// Run records req and delegates to Handler.
func (f *Fake) Run(ctx context.Context, req Request) (Result, error) {
	f.record(req)
	if f.Handler == nil {
		return Result{}, nil
	}
	return f.Handler(ctx, req)
}

// RunStream records req and delegates to StreamHandler.
func (f *Fake) RunStream(ctx context.Context, req Request, handlers StreamHandlers) (StreamResult, error) {
	f.record(req)
	if f.StreamHandler == nil {
		return StreamResult{}, nil
	}
	return f.StreamHandler(ctx, req, handlers)
}

func (f *Fake) record(req Request) {
	f.mu.Lock()
	f.requests = append(f.requests, cloneRequest(req))
	f.mu.Unlock()
}

// Requests returns a deep copy of every request Run has seen.
func (f *Fake) Requests() []Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]Request, len(f.requests))
	for i, req := range f.requests {
		out[i] = cloneRequest(req)
	}
	return out
}

func cloneRequest(req Request) Request {
	clone := req
	clone.Argv = append([]string(nil), req.Argv...)
	if req.Stdin != nil {
		clone.Stdin = append([]byte(nil), req.Stdin...)
	}
	if req.Env != nil {
		clone.Env = make(map[string]string, len(req.Env))
		for key, value := range req.Env {
			clone.Env[key] = value
		}
	}
	return clone
}
