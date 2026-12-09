//go:build !windows

package wslbridge

import "context"

func run(ctx context.Context, args []string, version string) error {
	return ErrUnsupported
}
