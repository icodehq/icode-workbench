package workspace

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

// Options configures the workspace service.
type Options struct {
	DataDir      string
	WorktreeRoot string
	Store        *hostdata.Store
	Engine       *gitx.Engine
	Now          func() time.Time
	Warnf        func(format string, args ...any)
}

// Service owns repositories and worktrees. It does not close Store.
type Service struct {
	opts   Options
	store  *hostdata.Store
	git    *gitx.Engine
	events *eventHub
}

// New validates options and constructs the service.
func New(opts Options) (*Service, error) {
	if !filepath.IsAbs(opts.DataDir) || strings.IndexByte(opts.DataDir, 0) >= 0 {
		return nil, fmt.Errorf("%w: DataDir must be an absolute path", ErrInvalidRequest)
	}
	dataDir := filepath.Clean(opts.DataDir)
	if opts.Store == nil {
		return nil, fmt.Errorf("%w: Store is required", ErrInvalidRequest)
	}
	if opts.WorktreeRoot == "" {
		opts.WorktreeRoot = filepath.Join(dataDir, "worktrees")
	}
	if !filepath.IsAbs(opts.WorktreeRoot) || strings.IndexByte(opts.WorktreeRoot, 0) >= 0 {
		return nil, fmt.Errorf("%w: WorktreeRoot must be an absolute path", ErrInvalidRequest)
	}
	opts.DataDir = dataDir
	opts.WorktreeRoot = filepath.Clean(opts.WorktreeRoot)
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Warnf == nil {
		opts.Warnf = func(string, ...any) {}
	}
	engine := opts.Engine
	if engine == nil {
		runner, err := execx.NewLocal(execx.Options{})
		if err != nil {
			return nil, err
		}
		engine, err = gitx.New(runner, gitx.Options{ProbeDir: dataDir})
		if err != nil {
			return nil, err
		}
	}
	return &Service{opts: opts, store: opts.Store, git: engine, events: newEventHub()}, nil
}

// Close releases service resources. The underlying hostdata.Store is owned by
// the host and is not closed here.
func (s *Service) Close() error {
	if s != nil && s.events != nil {
		s.events.close()
	}
	return nil
}

func (s *Service) now() time.Time { return s.opts.Now().UTC() }

func newID(prefix string) string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic("workspace: crypto/rand failed: " + err.Error())
	}
	return prefix + hex.EncodeToString(raw[:])
}
