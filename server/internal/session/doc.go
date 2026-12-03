// Package session is the host's session runtime.
//
// A Session is durable identity: worktree ID, harness, provider, title, and
// resume metadata. An incarnation is one PTY process launch. Persisted
// live/starting state is never authoritative after a host restart; active rows
// become unavailable and are not adopted.
//
// The service composes harness detection, provider materialization, activity,
// and ptyx. Worktree validation is delegated to an injected WorktreeResolver;
// session never performs Git operations. External callers use only this
// package's Snapshot, Terminal, Event, and Subscription types; they never
// receive ptyx or provider runtime handles. Activity is advisory and in-memory.
// Provider credentials are resolved through ProviderResolver and only the
// provider ID is persisted.
package session
