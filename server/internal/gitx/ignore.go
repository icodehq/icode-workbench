package gitx

import (
	"context"
	"strings"
)

// CheckIgnore returns the paths that Git's ignore rules match. The returned
// spelling is Git's (for example a directory may come back without a trailing
// slash).
func (w *Worktree) CheckIgnore(ctx context.Context, paths []string) ([]string, error) {
	if len(paths) == 0 {
		return []string{}, nil
	}
	var stdin strings.Builder
	for _, path := range paths {
		if err := validateRelativePath(path); err != nil {
			return nil, err
		}
		stdin.WriteString(path)
		stdin.WriteByte(0)
	}
	cmd := w.engine.cmd(ClassObserve, "check-ignore", "check-ignore", "--stdin", "-z")
	cmd.stdin = []byte(stdin.String())
	cmd.timeout = w.engine.opts.MutateTimeout
	cmd.env = map[string]string{"GIT_LITERAL_PATHSPECS": "0"}
	cmd = acceptsCodes(cmd, 1)
	res, err := w.engine.run(ctx, w.dir, cmd)
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		return []string{}, nil
	}
	ignored := make([]string, 0, len(paths))
	for _, record := range strings.Split(res.Stdout, "\x00") {
		if record == "" {
			continue
		}
		record = strings.ReplaceAll(record, "\\", "/")
		record = strings.TrimPrefix(record, "./")
		if record != "" {
			ignored = append(ignored, record)
		}
	}
	return ignored, nil
}
