package workspace

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/cloneauth"
	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/gitx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/trashx"
)

// Options configures the workspace service.
type Options struct {
	DataDir      string
	WorktreeRoot string
	Store        *hostdata.Store
	Engine       *gitx.Engine
	Runner       execx.Runner
	Now          func() time.Time
	Warnf        func(format string, args ...any)
}

// Service owns repositories and worktrees. It does not close Store.
type Service struct {
	opts   Options
	store  *hostdata.Store
	git    *gitx.Engine
	runner execx.Runner
	events *eventHub
	files  *fsx.Engine
	trash  *trashx.Store

	pendingMu sync.Mutex
	pending   map[string]pendingCredential

	prepCtx    context.Context
	prepCancel context.CancelFunc
	prepMu     sync.Mutex
	prepWork   map[string]context.CancelFunc
	prepSubs   map[string]map[uint64]chan PreparationProgress
	prepLast   map[string]PreparationProgress
	prepSeq    uint64

	fileIndexMu  sync.Mutex
	fileIndexes  map[fileIndexKey]*fileIndexEntry
	fileIndexSeq uint64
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
	runner := opts.Runner
	if runner == nil {
		local, err := execx.NewLocal(execx.Options{})
		if err != nil {
			return nil, err
		}
		runner = local
	}
	engine := opts.Engine
	if engine == nil {
		var err error
		engine, err = gitx.New(runner, gitx.Options{ProbeDir: dataDir})
		if err != nil {
			return nil, err
		}
	}
	cloneauth.Sweep(dataDir)
	files, err := fsx.New(fsx.Options{
		Ignore: fsx.IgnoreConfig{
			RespectGitignore: true,
			CaseInsensitive:  runtime.GOOS == "windows" || runtime.GOOS == "darwin",
		},
		UploadDir: filepath.Join(dataDir, "uploads"),
	})
	if err != nil {
		return nil, err
	}
	trash, err := trashx.New(dataDir)
	if err != nil {
		return nil, err
	}
	prepCtx, prepCancel := context.WithCancel(context.Background())
	return &Service{
		opts: opts, store: opts.Store, git: engine, runner: runner, events: newEventHub(),
		files:   files,
		trash:   trash,
		pending: make(map[string]pendingCredential),
		prepCtx: prepCtx, prepCancel: prepCancel,
		prepWork: make(map[string]context.CancelFunc),
		prepSubs: make(map[string]map[uint64]chan PreparationProgress),
		prepLast: make(map[string]PreparationProgress),
	}, nil
}

// Close releases service resources. The underlying hostdata.Store is owned by
// the host and is not closed here.
func (s *Service) Close() error {
	if s != nil {
		if s.prepCancel != nil {
			s.prepCancel()
		}
		if s.events != nil {
			s.events.close()
		}
		s.closeFileIndexes()
		if s.files != nil {
			_ = s.files.Close()
		}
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
