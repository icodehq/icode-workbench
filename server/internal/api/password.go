package api

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/crypto/argon2"
)

type passwordParams struct {
	time    uint32
	memory  uint32
	threads uint8
	keyLen  uint32
	saltLen uint32
}

var defaultPasswordParams = passwordParams{
	time: 3, memory: 64 * 1024, threads: 4, keyLen: 32, saltLen: 16,
}

var passwordSlots = make(chan struct{}, 2)

type passwordHasher struct {
	params passwordParams
	dummy  struct {
		once sync.Once
		hash string
	}
}

func newPasswordHasher() *passwordHasher {
	return &passwordHasher{params: defaultPasswordParams}
}

func validatePassword(password string) error {
	if len(password) < 12 || len(password) > 256 {
		return fmt.Errorf("%w: password must be 12-256 bytes", ErrInvalidPassword)
	}
	return nil
}

func (h *passwordHasher) hash(password string) (string, error) {
	salt := make([]byte, h.params.saltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	passwordSlots <- struct{}{}
	defer func() { <-passwordSlots }()
	key := argon2.IDKey([]byte(password), salt, h.params.time, h.params.memory,
		h.params.threads, h.params.keyLen)
	return encodePHC(h.params, salt, key), nil
}

func (h *passwordHasher) verify(encoded, password string) (bool, bool, error) {
	params, salt, expected, err := decodePHC(encoded)
	if err != nil {
		return false, false, err
	}
	passwordSlots <- struct{}{}
	defer func() { <-passwordSlots }()
	actual := argon2.IDKey([]byte(password), salt, params.time, params.memory,
		params.threads, uint32(len(expected)))
	ok := subtle.ConstantTimeCompare(actual, expected) == 1
	needsRehash := params != h.params
	return ok, needsRehash, nil
}

// verifyUnknown performs a real Argon2 verification for an unknown username so
// login timing does not reveal whether an account exists.
func (h *passwordHasher) verifyUnknown(password string) {
	h.dummy.once.Do(func() {
		hash, err := h.hash(randomHex(16))
		if err == nil {
			h.dummy.hash = hash
		}
	})
	if h.dummy.hash == "" {
		return
	}
	_, _, _ = h.verify(h.dummy.hash, password)
}

func encodePHC(params passwordParams, salt, key []byte) string {
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		params.memory, params.time, params.threads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key))
}

func decodePHC(encoded string) (passwordParams, []byte, []byte, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return passwordParams{}, nil, nil, errors.New("api: unsupported password hash")
	}
	if parts[2] != "v=19" {
		return passwordParams{}, nil, nil, errors.New("api: unsupported argon2 version")
	}
	params := passwordParams{}
	for _, field := range strings.Split(parts[3], ",") {
		name, value, ok := strings.Cut(field, "=")
		if !ok {
			return passwordParams{}, nil, nil, errors.New("api: invalid password hash parameters")
		}
		parsed, err := strconv.ParseUint(value, 10, 32)
		if err != nil {
			return passwordParams{}, nil, nil, errors.New("api: invalid password hash parameters")
		}
		switch name {
		case "m":
			params.memory = uint32(parsed)
		case "t":
			params.time = uint32(parsed)
		case "p":
			params.threads = uint8(parsed)
		default:
			return passwordParams{}, nil, nil, errors.New("api: unsupported password hash parameter")
		}
	}
	if params.memory < 8*uint32(params.threads) || params.memory > 1<<20 ||
		params.time == 0 || params.time > 20 || params.threads == 0 || params.threads > 32 {
		return passwordParams{}, nil, nil, errors.New("api: invalid password hash cost")
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 || len(salt) > 64 {
		return passwordParams{}, nil, nil, errors.New("api: invalid password salt")
	}
	key, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(key) < 16 || len(key) > 128 {
		return passwordParams{}, nil, nil, errors.New("api: invalid password hash")
	}
	params.keyLen = uint32(len(key))
	params.saltLen = uint32(len(salt))
	return params, salt, key, nil
}
