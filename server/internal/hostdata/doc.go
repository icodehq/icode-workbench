// Package hostdata is the host-local source of truth for repositories,
// worktrees, and sessions.
//
// Ownership rules:
//   - The workspace package owns repositories and worktrees. It writes those
//     tables through this package's typed stores.
//   - The session package owns sessions. It writes the sessions table through
//     this package's typed stores.
//   - Cross-aggregate reads are allowed inside a transaction when they enforce
//     a rule, for example "a session may only be created for a ready worktree"
//     or "a worktree with sessions may not be removed". Those rules live in
//     the transaction helpers below so every caller gets the same behavior.
//
// The store is deliberately small: it exposes typed stores and WithTx, never a
// *sql.DB. Hosts open one store, pass it to workspace and session services, and
// close it after both services have stopped.
package hostdata
