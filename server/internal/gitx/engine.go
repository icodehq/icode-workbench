package gitx

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

const (
	defaultStatusLimit     = 10_000
	defaultChangeFileLimit = 1_000
	defaultPatchBudget     = 2*1024*1024 + 64*1024

	minGitMajor = 2
	minGitMinor = 25
)

// Options configures the Git engine.
type Options struct {
	// GitPath is the Git executable or name; default "git".
	GitPath string
	// Platform overrides the host platform used for path-case and Windows
	// specific behavior; default runtime.GOOS.
	Platform string
	// ProbeDir is the absolute directory used for the version probe;
	// default os.TempDir().
	ProbeDir string
	// Host is the filesystem seam; default the OS filesystem.
	Host Host

	ReadTimeout    time.Duration // default 10s
	MutateTimeout  time.Duration // default 30s
	NetworkTimeout time.Duration // default 120s
	FetchTimeout   time.Duration // default 5m
	CloneTimeout   time.Duration // default 30m

	StatusLimit     int   // default 10_000
	ChangeFileLimit int   // default 1_000
	PatchBudget     int64 // default 2 MiB + 64 KiB
}

// Engine is the Git service factory: it owns the Runner, the command contract,
// and the shared Repository/Worktree registries.
type Engine struct {
	runner  execx.Runner
	opts    Options
	gitPath string

	versionMu          sync.Mutex
	version            string
	gitMajor, gitMinor int

	reposMu sync.Mutex
	repos   map[string]*Repository

	worktreesMu sync.Mutex
	worktrees   map[string]*Worktree
}

// New validates opts and returns an engine. It performs no I/O; the Git version
// probe happens lazily and is cached.
func New(runner execx.Runner, opts Options) (*Engine, error) {
	if runner == nil {
		return nil, fmt.Errorf("gitx: runner must not be nil")
	}
	if opts.GitPath == "" {
		opts.GitPath = "git"
	}
	if opts.Platform == "" {
		opts.Platform = runtime.GOOS
	}
	if opts.ProbeDir == "" {
		opts.ProbeDir = os.TempDir()
	}
	if !filepath.IsAbs(opts.ProbeDir) {
		return nil, fmt.Errorf("gitx: ProbeDir must be absolute")
	}
	if opts.Host == nil {
		opts.Host = osHost{}
	}
	if opts.ReadTimeout < 0 || opts.MutateTimeout < 0 || opts.NetworkTimeout < 0 ||
		opts.FetchTimeout < 0 || opts.CloneTimeout < 0 {
		return nil, fmt.Errorf("gitx: timeouts must not be negative")
	}
	if opts.ReadTimeout == 0 {
		opts.ReadTimeout = 10 * time.Second
	}
	if opts.MutateTimeout == 0 {
		opts.MutateTimeout = 30 * time.Second
	}
	if opts.NetworkTimeout == 0 {
		opts.NetworkTimeout = 120 * time.Second
	}
	if opts.FetchTimeout == 0 {
		opts.FetchTimeout = 5 * time.Minute
	}
	if opts.CloneTimeout == 0 {
		opts.CloneTimeout = 30 * time.Minute
	}
	if opts.StatusLimit < 0 || opts.ChangeFileLimit < 0 || opts.PatchBudget < 0 {
		return nil, fmt.Errorf("gitx: limits must not be negative")
	}
	if opts.StatusLimit == 0 {
		opts.StatusLimit = defaultStatusLimit
	}
	if opts.ChangeFileLimit == 0 {
		opts.ChangeFileLimit = defaultChangeFileLimit
	}
	if opts.PatchBudget == 0 {
		opts.PatchBudget = defaultPatchBudget
	}
	return &Engine{
		runner:    runner,
		opts:      opts,
		gitPath:   opts.GitPath,
		repos:     make(map[string]*Repository),
		worktrees: make(map[string]*Worktree),
	}, nil
}

var gitVersionPattern = regexp.MustCompile(`git version (\d+)\.(\d+)`)

// Version returns the host Git version string and enforces the minimum.
func (e *Engine) Version(ctx context.Context) (string, error) {
	e.versionMu.Lock()
	if e.version != "" {
		version := e.version
		e.versionMu.Unlock()
		return version, nil
	}
	e.versionMu.Unlock()

	res, err := e.runner.Run(ctx, execx.Request{
		Dir:          e.opts.ProbeDir,
		Argv:         []string{e.gitPath, "--version"},
		Env:          e.requestEnv(ClassObserve, nil),
		UnsetEnv:     gitIsolationEnv,
		Timeout:      10 * time.Second,
		StdoutBudget: 64 << 10,
		StderrBudget: 4 << 10,
	})
	if err != nil {
		if errors.Is(err, execx.ErrStart) {
			return "", withSentinel(ErrGitUnavailable, err)
		}
		return "", err
	}
	if res.ExitCode != 0 {
		return "", &CommandError{
			Class:    ClassObserve,
			Op:       "version",
			ExitCode: res.ExitCode,
			Stderr:   boundedDetail(res.StderrTail, 2048),
		}
	}
	raw := strings.TrimSpace(res.Stdout)
	match := gitVersionPattern.FindStringSubmatch(raw)
	if match == nil {
		return "", fmt.Errorf("%w: cannot parse %q", ErrUnsupportedGit, raw)
	}
	major, _ := strconv.Atoi(match[1])
	minor, _ := strconv.Atoi(match[2])
	if major < minGitMajor || (major == minGitMajor && minor < minGitMinor) {
		return "", fmt.Errorf("%w: git %d.%d (need >= %d.%d)", ErrUnsupportedGit, major, minor, minGitMajor, minGitMinor)
	}

	e.versionMu.Lock()
	e.version = raw
	e.gitMajor = major
	e.gitMinor = minor
	e.versionMu.Unlock()
	return raw, nil
}

func (e *Engine) ensureVersion(ctx context.Context) error {
	_, err := e.Version(ctx)
	return err
}

// requireVersion gates features added after the minimum Git version.
func (e *Engine) requireVersion(ctx context.Context, major, minor int) error {
	if _, err := e.Version(ctx); err != nil {
		return err
	}
	e.versionMu.Lock()
	haveMajor, haveMinor := e.gitMajor, e.gitMinor
	e.versionMu.Unlock()
	if haveMajor < major || (haveMajor == major && haveMinor < minor) {
		return fmt.Errorf("%w: requires git %d.%d (have %d.%d)", ErrUnsupportedGit, major, minor, haveMajor, haveMinor)
	}
	return nil
}

// OpenRepository resolves dir to its shared Repository handle.
func (e *Engine) OpenRepository(ctx context.Context, dir string) (*Repository, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	info, err := e.opts.Host.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrNotRepository, dir, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%w: %s is not a directory", ErrNotRepository, dir)
	}

	res, err := e.run(ctx, abs,
		acceptsCodes(e.cmd(ClassObserve, "rev-parse", "rev-parse", "--git-common-dir", "--is-bare-repository"), 128))
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		return nil, &CommandError{
			Class:    ClassObserve,
			Op:       "rev-parse",
			ExitCode: res.ExitCode,
			Stderr:   boundedDetail(res.StderrTail, 2048),
			Err:      ErrNotRepository,
		}
	}
	lines := strings.Split(strings.TrimRight(res.Stdout, "\r\n"), "\n")
	if len(lines) < 2 {
		return nil, fmt.Errorf("%w: unexpected rev-parse output", ErrNotRepository)
	}
	commonDir := resolvePath(abs, strings.TrimSpace(lines[0]))
	bare := strings.TrimSpace(lines[1]) == "true"
	key := canonicalKey(e.opts.Host, commonDir, e.opts.Platform)

	e.reposMu.Lock()
	if repo, ok := e.repos[key]; ok {
		e.reposMu.Unlock()
		return repo, nil
	}
	e.reposMu.Unlock()

	root := ""
	if !bare {
		if infos, listErr := e.listWorktreesAt(ctx, abs); listErr == nil && len(infos) > 0 {
			root = infos[0].Path
		}
	}
	if root == "" {
		root = commonDir
	}
	repo := &Repository{engine: e, commonDir: commonDir, root: root, bare: bare, queue: newKeyedQueue()}

	e.reposMu.Lock()
	if existing, ok := e.repos[key]; ok {
		e.reposMu.Unlock()
		return existing, nil
	}
	e.repos[key] = repo
	e.reposMu.Unlock()
	return repo, nil
}

// OpenWorktree resolves dir to its shared Worktree handle.
func (e *Engine) OpenWorktree(ctx context.Context, dir string) (*Worktree, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	repo, err := e.OpenRepository(ctx, abs)
	if err != nil {
		return nil, err
	}
	if repo.Bare() {
		return nil, fmt.Errorf("%w: %s", ErrBareRepository, dir)
	}

	toplevel, err := e.runText(ctx, abs, e.cmd(ClassObserve, "show-toplevel", "rev-parse", "--show-toplevel"))
	if err != nil {
		return nil, err
	}
	toplevel = strings.TrimSpace(toplevel)
	if toplevel == "" {
		return nil, fmt.Errorf("%w: %s has no worktree", ErrNotWorktree, dir)
	}
	gitDirText, err := e.runText(ctx, abs, e.cmd(ClassObserve, "git-dir", "rev-parse", "--git-dir"))
	if err != nil {
		return nil, err
	}
	gitDir := resolvePath(toplevel, strings.TrimSpace(gitDirText))
	key := canonicalKey(e.opts.Host, toplevel, e.opts.Platform)

	e.worktreesMu.Lock()
	if wt, ok := e.worktrees[key]; ok {
		e.worktreesMu.Unlock()
		return wt, nil
	}
	e.worktreesMu.Unlock()

	wt := &Worktree{engine: e, repo: repo, dir: toplevel, gitDir: gitDir, queue: newKeyedQueue()}
	e.worktreesMu.Lock()
	if existing, ok := e.worktrees[key]; ok {
		e.worktreesMu.Unlock()
		return existing, nil
	}
	e.worktrees[key] = wt
	e.worktreesMu.Unlock()
	return wt, nil
}

func acceptsCodes(cmd command, codes ...int) command {
	cmd.accepts = func(exitCode int) bool {
		for _, code := range codes {
			if exitCode == code {
				return true
			}
		}
		return false
	}
	return cmd
}
