package session

import (
	"context"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// TerminalSession is the terminal process owner interface used by the session
// service. *ptyx.Session implements it in embedded mode; the sessiond terminal
// proxy implements it when sessions are owned by a daemon slot.
type TerminalSession interface {
	ID() string
	State() ptyx.State
	Attach(clientID string) (*ptyx.Attachment, error)
	Size() (uint16, uint16)
	Done() <-chan struct{}
	ExitStatus() (ptyx.ExitStatus, bool)
	AcquireInput(clientID string) error
	TakeoverInput(clientID string) error
	ReleaseInput(clientID string)
	Write(clientID string, p []byte) (int, error)
	Resize(cols, rows uint16) error
	Terminate() error
	Close() error
}

// TerminalOwnerSpec describes one terminal process to spawn in a session
// owner. Activity preparation happens inside the owner so hook endpoints stay
// valid across host restarts.
type TerminalOwnerSpec struct {
	SessionID       string
	IncarnationID   string
	Argv            []string
	Dir             string
	Env             []string
	Cols            uint16
	Rows            uint16
	ScrollbackBytes int
	Activity        *activity.Spec
	CleanupPaths    []string
}

// TerminalOwner creates, reattaches and removes terminal processes.
type TerminalOwner interface {
	SpawnTerminal(ctx context.Context, spec TerminalOwnerSpec) (TerminalSession, error)
	AttachTerminal(ctx context.Context, sessionID, incarnationID string, sinceSeq int64) (TerminalSession, error)
	RemoveTerminal(ctx context.Context, sessionID, incarnationID string) error
}

// OwnerActivityUpdate projects activity transitions produced by a session
// owner into the host activity service for snapshots and attention.
type OwnerActivityUpdate struct {
	SessionID       string
	IncarnationID   string
	Harness         string
	Summary         activity.Summary
	ClaudeSessionID string
}

// Adoption registers an already-live session owned by a daemon slot. The
// session service skips recovery cleanup for it, installs the provided proxy
// runtime and resumes event consumption from the durable cursor.
type Adoption struct {
	SessionID       string
	IncarnationID   string
	Chat            ChatSession
	Terminal        TerminalSession
	SlotID          string
	DaemonVersion   string
	DaemonProtocol  int
	RuntimeID       string
	AckedSeq        int64
	PendingRequests []string
	Activity        *activity.Summary
}

// OwnerInfo is implemented by daemon-backed chat/terminal proxies so the host
// can persist the session_owner_runtime routing row.
type OwnerInfo interface {
	OwnerSlotInfo() (slotID, daemonVersion string, protocol int, runtimeID string)
}

// OwnerAckCommitter is implemented by owner backends that buffer adoption acks
// until the candidate host passes its health window.
type OwnerAckCommitter interface {
	CommitOwnerAcks(ctx context.Context) error
	DropOwnerAcks()
}

// OwnerEventAcker is implemented by chat proxies to acknowledge one processed
// daemon event after its durable DB handling completes.
type OwnerEventAcker interface {
	AckEvent(seq int64)
}
