package gitx

import (
	"context"
	"fmt"
	"strings"
)

// ConfigGet reads one effective Git configuration value in dir. It returns
// found=false when the key is unset. The directory need not be a repository:
// Git still resolves system and global configuration from it.
func (e *Engine) ConfigGet(ctx context.Context, dir, key string) (string, bool, error) {
	res, err := e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassObserve, "config-get", "config", "--get", key), 1))
	if err != nil {
		return "", false, err
	}
	switch res.ExitCode {
	case 0:
		return strings.TrimSpace(res.Stdout), true, nil
	case 1:
		return "", false, nil
	default:
		return "", false, fmt.Errorf("%w: git config --get %s exited %d",
			ErrInvalidArgument, key, res.ExitCode)
	}
}

// ConfigSetLocal writes one repository-local configuration value.
func (e *Engine) ConfigSetLocal(ctx context.Context, dir, key, value string) error {
	_, err := e.run(ctx, dir,
		e.cmd(ClassMutate, "config-set", "config", "--local", key, value))
	return err
}

// ConfigUnsetAllLocal removes every repository-local value for key. An unset
// key is not an error.
func (e *Engine) ConfigUnsetAllLocal(ctx context.Context, dir, key string) error {
	_, err := e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassMutate, "config-unset", "config", "--local", "--unset-all", key), 5))
	return err
}

// ConfigAddLocal appends one repository-local value for key.
func (e *Engine) ConfigAddLocal(ctx context.Context, dir, key, value string) error {
	_, err := e.run(ctx, dir,
		e.cmd(ClassMutate, "config-add", "config", "--local", "--add", key, value))
	return err
}

// ConfigSetLocal was added above. ConfigGetAllLocal returns every local value.
func (e *Engine) ConfigGetAllLocal(ctx context.Context, dir, key string) ([]string, error) {
	res, err := e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassObserve, "config-get-all", "config", "--local", "--get-all", key), 1))
	if err != nil {
		return nil, err
	}
	if res.ExitCode == 1 {
		return nil, nil
	}
	text := strings.TrimRight(res.Stdout, "\r\n")
	if text == "" {
		return nil, nil
	}
	return strings.Split(text, "\n"), nil
}

// ConfigGetURLMatch returns URL-scoped values, if any.
func (e *Engine) ConfigGetURLMatch(ctx context.Context, dir, key, url string) ([]string, error) {
	res, err := e.run(ctx, dir,
		acceptsCodes(e.cmd(ClassObserve, "config-urlmatch", "config", "--get-urlmatch", key, url), 1))
	if err != nil {
		return nil, err
	}
	if res.ExitCode == 1 {
		return nil, nil
	}
	text := strings.TrimRight(res.Stdout, "\r\n")
	if text == "" {
		return nil, nil
	}
	return strings.Split(text, "\n"), nil
}
