package execx

// resolveExecutable resolves argv[0] to a concrete path. dir is the child's
// working directory; env is the merged environment used for PATH and PATHEXT.
func resolveExecutable(name, dir string, env []string) (string, error) {
	if isExplicitPath(name) {
		return resolveExplicitPath(name, dir)
	}
	return searchPath(name, dir, env)
}
