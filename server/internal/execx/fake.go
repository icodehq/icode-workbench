package execx

import (
	"context"
	"sync"
)

// Fake is a Runner for tests. Requests are recorded; Handler decides the
// result. A nil Handler returns a zero Result and no error.
type Fake struct {
	Handler func(ctx context.Context, req Request) (Result, error)

	mu       sync.Mutex
	requests []Request
}

// Run records req and delegates to Handler.
func (f *Fake) Run(ctx context.Context, req Request) (Result, error) {
	f.mu.Lock()
	f.requests = append(f.requests, cloneRequest(req))
	f.mu.Unlock()
	if f.Handler == nil {
		return Result{}, nil
	}
	return f.Handler(ctx, req)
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
