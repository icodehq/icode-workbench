//go:build !linux

package trashx

import (
	"context"
	"errors"
)

// ErrDestinationExists is defined in trash.go for every platform.

func trashItem(context.Context, Item) (Entry, error) {
	return Entry{}, ErrUnavailable
}

func restoreEntry(Entry) error {
	return errors.Join(ErrUnavailable, errors.New("restore is not implemented on this platform"))
}
