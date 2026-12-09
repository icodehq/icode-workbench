package wslbridge

import (
	"context"

	"github.com/coder/websocket"
)

// pump forwards WebSocket messages in both directions until either side ends.
// It is deliberately protocol-agnostic: the guest host owns the host protocol.
func pump(ctx context.Context, a, b *websocket.Conn) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer a.CloseNow()
	defer b.CloseNow()
	errCh := make(chan error, 2)
	go func() { errCh <- copyMessages(ctx, a, b) }()
	go func() { errCh <- copyMessages(ctx, b, a) }()
	err := <-errCh
	cancel()
	return err
}

func copyMessages(ctx context.Context, src, dst *websocket.Conn) error {
	for {
		typ, data, err := src.Read(ctx)
		if err != nil {
			return err
		}
		if err := dst.Write(ctx, typ, data); err != nil {
			return err
		}
	}
}
