//go:build windows

package wslbridge

import (
	"context"
	"errors"
	"fmt"
)

// list reads the WSL distribution table. The verbose table carries state,
// version and the default marker; the plain list is a fallback for WSL builds
// where the verbose command is unavailable.
func list(ctx context.Context) ([]DistroInfo, error) {
	out, err := wslList(ctx, "-l", "-v")
	if err == nil {
		distros := parseDistroInfoTable(decodeWSLOutput(out))
		if len(distros) > 0 {
			return distros, nil
		}
	}
	plain, plainErr := wslList(ctx, "-l", "-q")
	if plainErr == nil {
		names := parseDistroList(decodeWSLOutput(plain))
		if len(names) > 0 {
			distros := make([]DistroInfo, 0, len(names))
			for _, name := range names {
				distros = append(distros, DistroInfo{Name: name, SafeName: safeDistroName(name)})
			}
			return distros, nil
		}
	}
	if err != nil {
		return nil, fmt.Errorf("wslbridge: list WSL distributions: %w", err)
	}
	if plainErr != nil {
		return nil, fmt.Errorf("wslbridge: list WSL distributions: %w", plainErr)
	}
	return nil, errors.New("wslbridge: no WSL distributions found")
}
