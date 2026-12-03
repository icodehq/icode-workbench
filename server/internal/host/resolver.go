package host

import (
	"context"
	"fmt"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

type remoteResolver struct {
	agent *Agent
}

func (r *remoteResolver) Resolve(ctx context.Context, providerID string) (provider.Config, error) {
	if ctx == nil {
		return provider.Config{}, fmt.Errorf("host: nil context")
	}
	conn := r.agent.currentConn()
	if conn == nil {
		return provider.Config{}, protocol.Errorf(protocol.ErrAPIOffline, "control connection is unavailable")
	}
	callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var result protocol.ProviderResolveResult
	if err := conn.Call(callCtx, protocol.MethodProviderResolve,
		protocol.ProviderResolveParams{ProviderID: providerID}, &result); err != nil {
		return provider.Config{}, err
	}
	credential := result.Provider
	if credential.ID != providerID {
		return provider.Config{}, protocol.Errorf(protocol.ErrProviderResolve, "provider ID mismatch")
	}
	cfg := provider.Config{
		ID: credential.ID, Harness: provider.Harness(credential.Harness),
		Name: credential.Name, BaseURL: credential.BaseURL, Model: credential.Model,
		AuthStyle: credential.AuthStyle, APIKey: provider.NewSecret(credential.APIKey),
	}
	if err := cfg.Validate(); err != nil {
		return provider.Config{}, protocol.Errorf(protocol.ErrProviderResolve, "provider configuration is invalid")
	}
	return cfg, nil
}
