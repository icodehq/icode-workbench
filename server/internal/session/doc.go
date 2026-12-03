// Package session is the host's session composition root.
//
// A Session is durable identity: repository, managed worktree, harness,
// provider, title, and resume metadata. An incarnation is one PTY process
// launch. Persisted live/starting state is never authoritative after a host
// restart; active rows become unavailable and are not adopted.
//
// The service composes harness detection, provider materialization, activity,
// ptyx, and gitx. External callers use only this package's Snapshot, Terminal,
// Event, and Subscription types; they never receive ptyx or provider runtime
// handles. Activity is advisory and in-memory. Provider credentials are
// resolved through ProviderResolver and only the provider ID is persisted.
package session
