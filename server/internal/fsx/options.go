package fsx

import (
	"path/filepath"
	"runtime"
	"time"
)

const (
	defaultMaxListEntries   = 2000
	defaultMaxReadBytes     = int64(2 * 1024 * 1024)
	defaultBinarySniffBytes = 8000
	defaultMaxPathBytes     = 4096
	defaultETagCacheEntries = 4096

	defaultMaxWatchRoots         = 512
	defaultMaxBatchPaths         = 500
	defaultDebounce              = 150 * time.Millisecond
	defaultPollInterval          = time.Second
	defaultMaxNativeWatches      = 1024
	defaultNativeEventQueue      = 1024
	defaultNativeBufferSize      = 64 * 1024
	defaultPollMaxEntriesPerRoot = 5000
	defaultPollBudgetEntries     = 20000
	defaultIgnoreCacheEntries    = 4096
	defaultMaxUploadBytes        = int64(4) << 30
	defaultUploadSessionTTL      = 10 * time.Minute
	defaultMaxUploadSessions     = 64
	defaultListCacheTTL          = time.Second
	defaultListCacheEntries      = 64
	maxListCacheItems            = 20000

	minDebounce     = 50 * time.Millisecond
	maxDebounce     = 2 * time.Second
	minPollInterval = 100 * time.Millisecond
	maxPollInterval = 10 * time.Second
)

// DefaultWatchSkipDirs are pruned by the watcher at any depth. They remain
// visible in List; the service decides whether to show them.
var DefaultWatchSkipDirs = []string{
	".git", "node_modules", ".venv", "__pycache__", "dist", "out", "build",
	".next", ".turbo", "target",
}

// DefaultUserPatterns are hide-only names used by List/Ignored by default.
var DefaultUserPatterns = []string{".DS_Store", "Thumbs.db"}

// Options configures an Engine. Zero values select the defaults below.
type Options struct {
	// Platform overrides the host platform for path-case and Windows rules;
	// default runtime.GOOS.
	Platform string

	MaxListEntries   int   // 2000 entries per directory
	MaxReadBytes     int64 // 2 MiB; larger files are reported TooLarge
	BinarySniffBytes int   // 8000 leading bytes
	MaxPathBytes     int   // 4096
	ETagCacheEntries int   // 4096; -1 disables the cache

	MaxWatchRoots         int           // 512 visible roots per subscription
	MaxBatchPaths         int           // 500 paths per ChangeBatch
	Debounce              time.Duration // 150ms; clamped to [50ms, 2s]
	PollInterval          time.Duration // 1s; minimum 100ms
	MaxNativeWatches      int           // 1024
	NativeEventQueue      int           // 1024
	NativeBufferSize      int           // 64 KiB (Windows RDCW)
	PollMaxEntriesPerRoot int           // 5000
	PollBudgetEntries     int           // 20000 entries per tick
	WatchMode             WatchMode     // WatchAuto

	SyncWrites bool // File.Sync before rename; default false
	// DisableDirectWriteFallback turns off the non-atomic write used when
	// Windows refuses to rename over an existing file. The fallback is on by
	// default.
	DisableDirectWriteFallback bool

	Ignore IgnoreConfig

	// UploadDir is the host-private directory for in-progress upload staging
	// files. Empty uses a temporary directory owned by the Engine.
	UploadDir string
	// MaxUploadBytes bounds one uploaded file (default 4 GiB).
	MaxUploadBytes int64
	// UploadSessionTTL discards idle upload sessions (default 10 minutes).
	UploadSessionTTL time.Duration
	// MaxUploadSessions bounds concurrent upload sessions (default 64).
	MaxUploadSessions int

	// ListCacheTTL bounds how long one directory page snapshot is reused.
	// Zero uses the default (1s); mutations and watch events invalidate early.
	ListCacheTTL time.Duration
	// ListCacheEntries bounds cached directory snapshots (default 64).
	ListCacheEntries int
}

// IgnoreConfig configures the shared ignore matcher.
type IgnoreConfig struct {
	RespectGitignore bool     // default false; the service enables its setting
	UserPatterns     []string // nil = DefaultUserPatterns; empty = none
	ExtraPatterns    []string // service-supplied global + .git/info/exclude
	SkipDirs         []string // nil = DefaultWatchSkipDirs; watch-only
	CaseInsensitive  bool     // service passes Git core.ignoreCase
	CacheEntries     int      // 4096
}

func normalizeOptions(opts Options) (Options, error) {
	if opts.Platform == "" {
		opts.Platform = runtime.GOOS
	}
	if opts.MaxListEntries < 0 || opts.MaxReadBytes < 0 || opts.BinarySniffBytes < 0 ||
		opts.MaxPathBytes < 0 || opts.MaxWatchRoots < 0 || opts.MaxBatchPaths < 0 ||
		opts.MaxNativeWatches < 0 || opts.NativeEventQueue < 0 || opts.NativeBufferSize < 0 ||
		opts.PollMaxEntriesPerRoot < 0 || opts.PollBudgetEntries < 0 ||
		opts.MaxUploadBytes < 0 || opts.UploadSessionTTL < 0 || opts.MaxUploadSessions < 0 {
		return Options{}, invalidConfig("Options", "limits must not be negative")
	}
	if opts.ETagCacheEntries < -1 {
		return Options{}, invalidConfig("ETagCacheEntries", "must be -1 or greater")
	}
	if opts.Debounce < 0 || opts.PollInterval < 0 {
		return Options{}, invalidConfig("Options", "durations must not be negative")
	}
	if opts.WatchMode > WatchPoll {
		return Options{}, invalidConfig("WatchMode", "must be auto, native, or poll")
	}

	if opts.MaxListEntries == 0 {
		opts.MaxListEntries = defaultMaxListEntries
	}
	if opts.MaxReadBytes == 0 {
		opts.MaxReadBytes = defaultMaxReadBytes
	}
	if opts.BinarySniffBytes == 0 {
		opts.BinarySniffBytes = defaultBinarySniffBytes
	}
	if opts.MaxPathBytes == 0 {
		opts.MaxPathBytes = defaultMaxPathBytes
	}
	if opts.ETagCacheEntries == 0 {
		opts.ETagCacheEntries = defaultETagCacheEntries
	}
	if opts.MaxWatchRoots == 0 {
		opts.MaxWatchRoots = defaultMaxWatchRoots
	}
	if opts.MaxBatchPaths == 0 {
		opts.MaxBatchPaths = defaultMaxBatchPaths
	}
	if opts.MaxUploadBytes == 0 {
		opts.MaxUploadBytes = defaultMaxUploadBytes
	}
	if opts.UploadSessionTTL == 0 {
		opts.UploadSessionTTL = defaultUploadSessionTTL
	}
	if opts.MaxUploadSessions == 0 {
		opts.MaxUploadSessions = defaultMaxUploadSessions
	}
	if opts.ListCacheTTL == 0 {
		opts.ListCacheTTL = defaultListCacheTTL
	}
	if opts.ListCacheEntries == 0 {
		opts.ListCacheEntries = defaultListCacheEntries
	}
	if opts.UploadDir != "" {
		opts.UploadDir = filepath.Clean(opts.UploadDir)
	}
	if opts.Debounce == 0 {
		opts.Debounce = defaultDebounce
	}
	if opts.Debounce < minDebounce {
		opts.Debounce = minDebounce
	}
	if opts.Debounce > maxDebounce {
		opts.Debounce = maxDebounce
	}
	if opts.PollInterval == 0 {
		opts.PollInterval = defaultPollInterval
	}
	if opts.PollInterval < minPollInterval {
		opts.PollInterval = minPollInterval
	}
	if opts.PollInterval > maxPollInterval {
		opts.PollInterval = maxPollInterval
	}
	if opts.MaxNativeWatches == 0 {
		opts.MaxNativeWatches = defaultMaxNativeWatches
	}
	if opts.NativeEventQueue == 0 {
		opts.NativeEventQueue = defaultNativeEventQueue
	}
	if opts.NativeBufferSize == 0 {
		opts.NativeBufferSize = defaultNativeBufferSize
	}
	if opts.NativeBufferSize < 4096 {
		opts.NativeBufferSize = defaultNativeBufferSize
	}
	if opts.PollMaxEntriesPerRoot == 0 {
		opts.PollMaxEntriesPerRoot = defaultPollMaxEntriesPerRoot
	}
	if opts.PollBudgetEntries == 0 {
		opts.PollBudgetEntries = defaultPollBudgetEntries
	}
	ignore, err := normalizeIgnoreConfig(opts.Ignore)
	if err != nil {
		return Options{}, err
	}
	opts.Ignore = ignore
	return opts, nil
}

func normalizeIgnoreConfig(cfg IgnoreConfig) (IgnoreConfig, error) {
	if cfg.CacheEntries < 0 {
		return IgnoreConfig{}, invalidConfig("Ignore.CacheEntries", "must not be negative")
	}
	if cfg.CacheEntries == 0 {
		cfg.CacheEntries = defaultIgnoreCacheEntries
	}
	if cfg.UserPatterns == nil {
		cfg.UserPatterns = append([]string(nil), DefaultUserPatterns...)
	} else {
		cfg.UserPatterns = append([]string(nil), cfg.UserPatterns...)
	}
	if cfg.SkipDirs == nil {
		cfg.SkipDirs = append([]string(nil), DefaultWatchSkipDirs...)
	} else {
		cfg.SkipDirs = append([]string(nil), cfg.SkipDirs...)
	}
	cfg.ExtraPatterns = append([]string(nil), cfg.ExtraPatterns...)
	return cfg, nil
}
