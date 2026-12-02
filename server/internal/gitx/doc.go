// Package gitx implements iCode's Git layer on top of execx.
//
// The work unit is the Worktree (a checkout with its own working tree, HEAD,
// and index). The Repository is the shared parent reached through the common
// dir (objects, refs, config, worktree registry). A bare repository has a
// Repository and no Worktree.
//
// Every Git invocation is argv-only (never a shell) and carries a command
// contract: expected exit codes, a timeout class, an environment policy, and a
// pure parser. Operations are classified as Observe (concurrent reads), Local
// mutation (serialized per worktree), Ref mutation / registry (serialized per
// repository, CAS via update-ref), Integration (marker-driven state machine),
// and Network (long-running, streaming progress, host credentials).
//
// Lock ordering is Worktree queue -> Repository queue, never the reverse.
// Public mutation methods acquire their queue once and call unexported helpers
// that never re-acquire it.
//
// Minimum supported Git is 2.25. Worktree repair additionally requires 2.30.
package gitx
