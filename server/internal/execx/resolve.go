package execx

// ResolveExecutable resolves argv[0] to a concrete path using the same rules as
// Run: a name containing a path separator is made absolute against dir; a bare
// name searches PATH and, on Windows, PATH+PATHEXT. dir is the child's working
// directory, not the host process's.
//
// It is exported for ptyx so both launch paths resolve commands identically.
// Start still reports a missing or unstartable file.
func ResolveExecutable(name, dir string, env []string) (string, error) {
	return resolveExecutable(name, dir, env)
}

// resolveExecutable resolves argv[0] to a concrete path. dir is the child's
// working directory; env is the merged environment used for PATH and PATHEXT.
func resolveExecutable(name, dir string, env []string) (string, error) {
	if isExplicitPath(name) {
		return resolveExplicitPath(name, dir)
	}
	return searchPath(name, dir, env)
}
