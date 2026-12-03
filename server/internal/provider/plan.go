package provider

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"io/fs"
)

type filePlan struct {
	relativePath string
	contents     []byte
	mode         fs.FileMode
}

type seedSource struct {
	env         string
	envSegments []string
	homePaths   [][]string
}

type seedCopy struct {
	source seedSource
	target string
}

type seedLink struct {
	source seedSource
	target string
}

type seedMerge struct {
	source    seedSource
	target    string
	generated []byte
}

type seedSpec struct {
	copy  []seedCopy
	link  []seedLink
	merge *seedMerge
}

type homePlan struct {
	pathEnv string
	files   []filePlan
	seed    *seedSpec
}

// Plan is the validated, secret-bearing recipe output. It is opaque so callers
// cannot print or persist its args/env/file contents.
type Plan struct {
	fingerprint [sha256.Size]byte
	harness     Harness
	args        []string
	env         Env
	home        *homePlan
}

func newPlan(cfg Config, args []string, env Env, home *homePlan) *Plan {
	return &Plan{
		fingerprint: configFingerprint(cfg),
		harness:     cfg.Harness,
		args:        cloneStrings(args),
		env:         cloneEnv(env),
		home:        home,
	}
}

// String exposes no secret values.
func (p *Plan) String() string {
	if p == nil {
		return "provider.Plan(nil)"
	}
	return fmt.Sprintf(
		"provider.Plan{Harness:%q Args:%d EnvKeys:%v Home:%v}",
		p.harness, len(p.args), p.env.keys(), p.home != nil,
	)
}

// GoString covers %#v.
func (p *Plan) GoString() string { return p.String() }

// Format covers every fmt verb.
func (p *Plan) Format(f fmt.State, _ rune) {
	_, _ = io.WriteString(f, p.String())
}

func configFingerprint(cfg Config) [sha256.Size]byte {
	h := sha256.New()
	write := func(value string) {
		var length [8]byte
		binary.BigEndian.PutUint64(length[:], uint64(len(value)))
		_, _ = h.Write(length[:])
		_, _ = h.Write([]byte(value))
	}
	write(cfg.ID)
	write(string(cfg.Harness))
	write(cfg.BaseURL)
	write(cfg.Model)
	write(cfg.effectiveAuthStyle())
	write(cfg.APIKey.reveal())

	var sum [sha256.Size]byte
	copy(sum[:], h.Sum(nil))
	return sum
}

func cloneStrings(values []string) []string {
	if values == nil {
		return nil
	}
	out := make([]string, len(values))
	copy(out, values)
	return out
}

func cloneEnv(env Env) Env {
	if env == nil {
		return Env{}
	}
	out := make(Env, len(env))
	for key, value := range env {
		out[key] = value
	}
	return out
}
