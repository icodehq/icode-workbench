// Package activity turns host-observed agent evidence into advisory per-session
// state: what the agent is doing, whether it needs attention, and what a turn's
// outcome was.
//
// Activity never owns a PTY, a session, a process, or a permission decision. It
// is in-memory only; after a host restart a session is unknown rather than stale
// working. Evidence arrives from three places:
//
//   - an OutputObserver on ptyx output (OSC 7501 program status and terminal
//     titles);
//   - loopback HTTP posts from an app-owned Claude settings overlay;
//   - loopback HTTP posts from an app-owned OpenCode TUI plugin.
//
// The package is stdlib-only and intentionally does not import harness,
// provider, or ptyx. The session service copies harness capabilities into Spec
// and passes Prepared.Observer to ptyx.Spec.Observer.
//
// Privacy rules: raw payloads, tool inputs, transcript paths, and provider
// secrets are never logged or persisted. The OpenCode TUI plugin may post
// bounded prompt/message previews; those stay in memory and are exposed only
// through Summary. Pi's compaction status message is decoded only to recognize
// its fixed marker; the message itself is discarded.
package activity
