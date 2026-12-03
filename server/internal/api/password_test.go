package api

import (
	"errors"
	"strings"
	"testing"
)

func testPasswordHasher() *passwordHasher {
	return &passwordHasher{params: passwordParams{
		time: 1, memory: 8 * 1024, threads: 1, keyLen: 32, saltLen: 16,
	}}
}

func TestPasswordHashRoundTrip(t *testing.T) {
	hasher := testPasswordHasher()
	hash, err := hasher.hash("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=8192,t=1,p=1$") {
		t.Fatalf("hash = %q", hash)
	}
	ok, rehash, err := hasher.verify(hash, "correct horse battery staple")
	if err != nil || !ok || rehash {
		t.Fatalf("verify = %v, %v, %v", ok, rehash, err)
	}
	ok, _, err = hasher.verify(hash, "wrong password")
	if err != nil || ok {
		t.Fatalf("wrong verify = %v, %v", ok, err)
	}
	other, err := hasher.hash("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if other == hash {
		t.Fatal("passwords should use unique salts")
	}
}

func TestPasswordVerifyMalformed(t *testing.T) {
	hasher := testPasswordHasher()
	for _, value := range []string{
		"", "plain", "$argon2i$v=19$m=8192,t=1,p=1$c2FsdA$aGFzaA",
		"$argon2id$v=19$m=0,t=1,p=1$c2FsdA$aGFzaA",
		"$argon2id$v=19$m=8192,t=1,p=1$not-base64$aGFzaA",
	} {
		if _, _, err := hasher.verify(value, "password"); err == nil {
			t.Fatalf("verify(%q) succeeded", value)
		}
	}
}

func TestPasswordRehashDetection(t *testing.T) {
	oldHasher := &passwordHasher{params: passwordParams{
		time: 1, memory: 8 * 1024, threads: 1, keyLen: 32, saltLen: 16,
	}}
	hash, err := oldHasher.hash("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	newHasher := &passwordHasher{params: passwordParams{
		time: 2, memory: 8 * 1024, threads: 1, keyLen: 32, saltLen: 16,
	}}
	ok, rehash, err := newHasher.verify(hash, "correct horse battery staple")
	if err != nil || !ok || !rehash {
		t.Fatalf("verify = %v, %v, %v", ok, rehash, err)
	}
}

func TestPasswordPolicy(t *testing.T) {
	if err := validatePassword(strings.Repeat("a", 11)); !errors.Is(err, ErrInvalidPassword) {
		t.Fatalf("short password = %v", err)
	}
	if err := validatePassword(strings.Repeat("a", 12)); err != nil {
		t.Fatalf("valid password = %v", err)
	}
	if err := validatePassword(strings.Repeat("a", 257)); !errors.Is(err, ErrInvalidPassword) {
		t.Fatalf("long password = %v", err)
	}
}
