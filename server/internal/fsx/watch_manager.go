package fsx

import (
	"errors"
	"sync"
)

type watchBroker interface {
	add(sub *Subscription, abs, rel string) error
	remove(sub *Subscription, abs string)
	close() error
}

// watchManager is engine-scoped: one native broker and one poll broker are
// shared across workspaces and subscriptions.
type watchManager struct {
	opts Options

	mu     sync.Mutex
	closed bool
	subs   map[*Subscription]struct{}
	native *nativeBroker
	poll   *pollBroker
}

func newWatchManager(opts Options) *watchManager {
	return &watchManager{opts: opts, subs: make(map[*Subscription]struct{})}
}

func (m *watchManager) register(sub *Subscription) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ErrEngineClosed
	}
	m.subs[sub] = struct{}{}
	return nil
}

func (m *watchManager) unregister(sub *Subscription) {
	m.mu.Lock()
	delete(m.subs, sub)
	m.mu.Unlock()
}

func (m *watchManager) nativeBroker() (*nativeBroker, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrEngineClosed
	}
	if m.native == nil {
		broker, err := newNativeBroker(m.opts)
		if err != nil {
			return nil, err
		}
		m.native = broker
	}
	return m.native, nil
}

func (m *watchManager) pollBroker() (*pollBroker, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrEngineClosed
	}
	if m.poll == nil {
		m.poll = newPollBroker(m.opts)
	}
	return m.poll, nil
}

func (m *watchManager) CloseAll() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	subs := make([]*Subscription, 0, len(m.subs))
	for sub := range m.subs {
		subs = append(subs, sub)
	}
	m.subs = make(map[*Subscription]struct{})
	native := m.native
	poll := m.poll
	m.mu.Unlock()

	var errs []error
	for _, sub := range subs {
		if err := sub.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if native != nil {
		if err := native.close(); err != nil {
			errs = append(errs, err)
		}
	}
	if poll != nil {
		if err := poll.close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
