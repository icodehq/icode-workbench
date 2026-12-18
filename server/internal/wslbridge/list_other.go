//go:build !windows

package wslbridge

import "context"

func list(ctx context.Context) ([]DistroInfo, error) {
	return nil, ErrUnsupported
}
