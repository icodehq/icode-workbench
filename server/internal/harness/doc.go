// Package harness owns the CLI-agent catalog and launch-time detection for a
// host. It is stateless: it never starts sessions, owns PTYs, installs hooks,
// or tracks status.
//
// A Definition describes one launchable CLI agent or the user shell. Detection
// resolves the executable on the current host, runs a bounded probe, and
// classifies the result as available, unavailable, or detection_failed.
// Available detections carry an Argv that the session service passes directly
// to ptyx.Spec.Argv (or ptyx.Config.Argv); provider and resume arguments are
// appended by the session service. Windows .cmd/.bat shims are handled by
// ptyx, not here.
//
// The detector snapshots the process environment at construction. Use
// Environ to launch the detected command with the same base environment.
//
// Known gap: agents installed only on a user's login-shell PATH may be missed
// when icodelet runs as a service. A future hostenv snapshot should feed both
// the detector and the PTY.
package harness
