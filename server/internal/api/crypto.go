package api

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

const (
	metaKeyID    = "key_id"
	metaKeyCheck = "key_check"
	keyCheckAAD  = "icode-api/key-check/v1"
	keyCheckText = "icode-api key check"
	keySize      = 32
)

type keyring struct {
	key   []byte
	keyID string
}

func loadOrCreateKeyring(ctx context.Context, st *store, dataDir string, provided []byte) (*keyring, error) {
	key := append([]byte(nil), provided...)
	if len(key) > 0 && len(key) != keySize {
		return nil, fmt.Errorf("api: master key must be %d bytes", keySize)
	}
	keyPath := filepath.Join(dataDir, "master.key")
	generated := false
	if len(key) == 0 {
		fileKey, exists, err := readKeyFile(keyPath)
		if err != nil {
			return nil, err
		}
		if exists {
			key = fileKey
		} else {
			key = make([]byte, keySize)
			if _, err := rand.Read(key); err != nil {
				return nil, err
			}
			generated = true
		}
	}
	if len(key) != keySize {
		return nil, fmt.Errorf("api: master key must be %d bytes", keySize)
	}
	sum := sha256.Sum256(key)
	keyID := hex.EncodeToString(sum[:8])
	kr := &keyring{key: key, keyID: keyID}

	check, ok, err := st.meta(ctx, metaKeyCheck)
	if err != nil {
		return nil, err
	}
	if ok {
		plaintext, err := kr.openCombined(check, keyCheckAAD)
		if err != nil || string(plaintext) != keyCheckText {
			return nil, fmt.Errorf("api: master key does not match the existing database")
		}
		if stored, ok, _ := st.meta(ctx, metaKeyID); ok && string(stored) != keyID {
			return nil, fmt.Errorf("api: master key id does not match the existing database")
		}
	} else {
		count, err := st.providerCount(ctx)
		if err != nil {
			return nil, err
		}
		if count > 0 {
			return nil, fmt.Errorf("api: providers exist but %s is missing", metaKeyCheck)
		}
		sealed, err := kr.sealAAD(keyCheckAAD, []byte(keyCheckText))
		if err != nil {
			return nil, err
		}
		if err := st.setMeta(ctx, metaKeyCheck, sealed); err != nil {
			return nil, err
		}
		if err := st.setMeta(ctx, metaKeyID, []byte(keyID)); err != nil {
			return nil, err
		}
	}
	if generated {
		if err := writeKeyFile(keyPath, key); err != nil {
			return nil, err
		}
	}
	return kr, nil
}

func readKeyFile(path string) ([]byte, bool, error) {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, false, fmt.Errorf("api: %s must be a regular file", path)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, false, fmt.Errorf("api: %s must not be group/other accessible", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, false, err
	}
	if len(data) != keySize {
		return nil, false, fmt.Errorf("api: %s must contain exactly %d bytes", path, keySize)
	}
	return data, true, nil
}

func writeKeyFile(path string, key []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, key, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (k *keyring) Seal(providerID, harness string, version int, plaintext []byte) (nonce, ciphertext []byte, err error) {
	aad := providerAAD(providerID, harness, version)
	sealed, err := k.sealAAD(aad, plaintext)
	if err != nil {
		return nil, nil, err
	}
	return sealed[:12], sealed[12:], nil
}

func (k *keyring) Open(providerID, harness string, version int, nonce, ciphertext []byte) ([]byte, error) {
	aad := providerAAD(providerID, harness, version)
	return k.openAAD(nonce, ciphertext, aad)
}

func (k *keyring) aead() (cipher.AEAD, error) {
	block, err := aes.NewCipher(k.key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (k *keyring) sealAAD(aad string, plaintext []byte) ([]byte, error) {
	gcm, err := k.aead()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	sealed := gcm.Seal(nil, nonce, plaintext, []byte(aad))
	return append(nonce, sealed...), nil
}

func (k *keyring) openAAD(nonce, ciphertext []byte, aad string) ([]byte, error) {
	gcm, err := k.aead()
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, nonce, ciphertext, []byte(aad))
}

func (k *keyring) openCombined(combined []byte, aad string) ([]byte, error) {
	gcm, err := k.aead()
	if err != nil {
		return nil, err
	}
	if len(combined) < gcm.NonceSize() {
		return nil, fmt.Errorf("api: ciphertext is truncated")
	}
	return gcm.Open(nil, combined[:gcm.NonceSize()], combined[gcm.NonceSize():], []byte(aad))
}

func providerAAD(providerID, harness string, version int) string {
	return strings.Join([]string{providerID, harness, strconv.Itoa(version)}, "\x00")
}
