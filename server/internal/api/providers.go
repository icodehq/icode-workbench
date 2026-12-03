package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/provider"
)

// ErrNotFound means the requested host, token, or provider does not exist.
var ErrNotFound = errors.New("api: not found")

type providerPayload struct {
	BaseURL   string `json:"baseUrl"`
	Model     string `json:"model"`
	AuthStyle string `json:"authStyle"`
	APIKey    string `json:"apiKey"`
}

// ProviderInput is the create payload. The server assigns the provider ID.
type ProviderInput struct {
	Harness   provider.Harness
	Name      string
	BaseURL   string
	Model     string
	AuthStyle string
	APIKey    string
}

// ProviderPatch updates selected fields; nil leaves a field unchanged.
type ProviderPatch struct {
	Harness   *provider.Harness
	Name      *string
	BaseURL   *string
	Model     *string
	AuthStyle *string
	APIKey    *string
}

type providerStore struct {
	st      *store
	keyring *keyring
	now     func() time.Time
}

func newProviderStore(st *store, keyring *keyring, now func() time.Time) *providerStore {
	return &providerStore{st: st, keyring: keyring, now: now}
}

func (p *providerStore) Create(ctx context.Context, in ProviderInput) (provider.Metadata, error) {
	id := "prv_" + randomHex(16)
	cfg := provider.Config{
		ID: id, Harness: in.Harness, Name: in.Name, BaseURL: in.BaseURL,
		Model: in.Model, AuthStyle: in.AuthStyle, APIKey: provider.NewSecret(in.APIKey),
	}
	if err := cfg.Validate(); err != nil {
		return provider.Metadata{}, err
	}
	nonce, ciphertext, err := p.sealConfig(cfg)
	if err != nil {
		return provider.Metadata{}, err
	}
	now := p.now().UnixMilli()
	rec := ProviderRecord{
		ID: id, Harness: string(cfg.Harness), Name: cfg.Metadata().Name,
		Nonce: nonce, Ciphertext: ciphertext, KeyVersion: 1, KeyID: p.keyring.keyID,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := p.st.insertProvider(ctx, rec); err != nil {
		return provider.Metadata{}, err
	}
	return cfg.Metadata(), nil
}

func (p *providerStore) Update(ctx context.Context, id string, patch ProviderPatch) (provider.Metadata, error) {
	cfg, err := p.Get(ctx, id)
	if err != nil {
		return provider.Metadata{}, err
	}
	if patch.Harness != nil {
		cfg.Harness = *patch.Harness
	}
	if patch.Name != nil {
		cfg.Name = *patch.Name
	}
	if patch.BaseURL != nil {
		cfg.BaseURL = *patch.BaseURL
	}
	if patch.Model != nil {
		cfg.Model = *patch.Model
	}
	if patch.AuthStyle != nil {
		cfg.AuthStyle = *patch.AuthStyle
	}
	if patch.APIKey != nil {
		cfg.APIKey = provider.NewSecret(*patch.APIKey)
	}
	if err := cfg.Validate(); err != nil {
		return provider.Metadata{}, err
	}
	nonce, ciphertext, err := p.sealConfig(cfg)
	if err != nil {
		return provider.Metadata{}, err
	}
	now := p.now().UnixMilli()
	rec := ProviderRecord{
		ID: id, Harness: string(cfg.Harness), Name: cfg.Metadata().Name,
		Nonce: nonce, Ciphertext: ciphertext, KeyVersion: 1, KeyID: p.keyring.keyID,
		UpdatedAt: now,
	}
	if err := p.st.updateProvider(ctx, rec); err != nil {
		return provider.Metadata{}, err
	}
	return cfg.Metadata(), nil
}

func (p *providerStore) Get(ctx context.Context, id string) (provider.Config, error) {
	rec, err := p.st.provider(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return provider.Config{}, ErrNotFound
	}
	if err != nil {
		return provider.Config{}, err
	}
	return p.openRecord(rec)
}

func (p *providerStore) Metadata(ctx context.Context, id string) (provider.Metadata, error) {
	cfg, err := p.Get(ctx, id)
	if err != nil {
		return provider.Metadata{}, err
	}
	return cfg.Metadata(), nil
}

func (p *providerStore) List(ctx context.Context) ([]provider.Metadata, error) {
	records, err := p.st.providers(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]provider.Metadata, 0, len(records))
	for _, rec := range records {
		cfg, err := p.openRecord(rec)
		if err != nil {
			return nil, err
		}
		out = append(out, cfg.Metadata())
	}
	return out, nil
}

func (p *providerStore) Delete(ctx context.Context, id string) error {
	if _, err := p.st.provider(ctx, id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	return p.st.deleteProvider(ctx, id)
}

func (p *providerStore) sealConfig(cfg provider.Config) ([]byte, []byte, error) {
	payload := providerPayload{
		BaseURL: cfg.BaseURL, Model: cfg.Model, AuthStyle: cfg.AuthStyle,
		APIKey: cfg.APIKey.Reveal(),
	}
	plaintext, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, err
	}
	return p.keyring.Seal(cfg.ID, string(cfg.Harness), 1, plaintext)
}

func (p *providerStore) openRecord(rec ProviderRecord) (provider.Config, error) {
	if rec.KeyID != p.keyring.keyID {
		return provider.Config{}, fmt.Errorf("api: provider %s was encrypted with another master key", rec.ID)
	}
	plaintext, err := p.keyring.Open(rec.ID, rec.Harness, rec.KeyVersion, rec.Nonce, rec.Ciphertext)
	if err != nil {
		return provider.Config{}, fmt.Errorf("api: provider %s cannot be decrypted", rec.ID)
	}
	var payload providerPayload
	if err := json.Unmarshal(plaintext, &payload); err != nil {
		return provider.Config{}, fmt.Errorf("api: provider %s has an invalid payload", rec.ID)
	}
	cfg := provider.Config{
		ID: rec.ID, Harness: provider.Harness(rec.Harness), Name: rec.Name,
		BaseURL: payload.BaseURL, Model: payload.Model, AuthStyle: payload.AuthStyle,
		APIKey: provider.NewSecret(payload.APIKey),
	}
	if err := cfg.Validate(); err != nil {
		return provider.Config{}, err
	}
	return cfg, nil
}

func randomHex(n int) string {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		panic("api: crypto/rand unavailable: " + err.Error())
	}
	return hex.EncodeToString(buf)
}
