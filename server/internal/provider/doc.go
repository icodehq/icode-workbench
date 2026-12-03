// Package provider owns model-access translation for the four first-class
// agents: Claude Code, Codex, OpenCode, and Pi.
//
// A Config is a runtime-only value holding a base URL, model, auth style, and
// an opaque Secret. Build turns it into an opaque Plan; Materialize turns the
// Plan into a LaunchSpec (args + environment, plus Pi's generated home). The
// session service composes the LaunchSpec with a harness Detection:
//
//	harness.Detection.Argv + provider.LaunchSpec + resume args
//
// Provider does not start sessions, own PTYs, frame prompts, install hooks,
// track status, persist credentials, or encrypt keys. The host settings layer
// stores ciphertext, decrypts on launch/test, and constructs Config with
// NewSecret. Pi is the only harness that writes a key to disk, because its CLI
// reads models.json; that file is 0600 inside a 0700 directory.
//
// The connectivity Probe is the only deliberate network egress and is intended
// for a user-triggered Settings test, not every launch. LaunchSpec.Env and the
// Pi home are sensitive: never log them.
package provider
