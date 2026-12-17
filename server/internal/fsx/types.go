package fsx

import "time"

// Kind is the kind of one filesystem entry.
type Kind uint8

const (
	KindFile Kind = iota + 1
	KindDirectory
)

func (k Kind) String() string {
	switch k {
	case KindFile:
		return "file"
	case KindDirectory:
		return "directory"
	default:
		return "unknown"
	}
}

// Entry is one directory entry. Size is nil for directories and when the host
// cannot report it; ModifiedAtMillis is nil when unavailable.
type Entry struct {
	Name             string
	Path             string
	Kind             Kind
	Size             *int64
	ModifiedAtMillis *int64
	// Ignored reports a user-pattern or .gitignore match. Hidden entries are
	// omitted by ListPage unless IncludeIgnored is set.
	Ignored bool
}

// ListOptions filters and pages one directory listing. The zero value lists
// every non-.git entry up to MaxListEntries from the start.
type ListOptions struct {
	Offset int
	// Limit caps this page; zero uses MaxListEntries and larger values clamp to it.
	Limit int
	// IncludeIgnored includes entries hidden by user patterns or .gitignore.
	IncludeIgnored bool
	// IncludeDotfiles includes entries whose name starts with a dot.
	IncludeDotfiles bool
	// Sort selects "name" (default), "type", or "modified".
	Sort string
	// Direction selects "asc" (default) or "desc".
	Direction string
	// Revision is the snapshot token returned by a previous page. When set and
	// the snapshot changed, ListPage returns the first page with Stale=true.
	Revision string
	// OmitMetadata skips page metadata (size, modified time) for callers such
	// as the recursive file index that only need names and kinds.
	OmitMetadata bool
}

// Listing is one directory read. Total is the number of entries that matched
// the list filters before pagination. Truncated means more matching entries
// exist after this page.
type Listing struct {
	Path      string
	Entries   []Entry
	Truncated bool
	Total     int
	// Revision identifies the directory snapshot this page came from. Pass it
	// back with Offset to keep pagination consistent.
	Revision string
	// Stale is true when a requested Revision no longer matches and Entries is
	// the replacement first page.
	Stale bool
}

// Content is one file read. Data is empty for binary and too-large files.
type Content struct {
	Path                   string
	Data                   []byte
	Size                   int64
	ETag                   string
	Binary                 bool
	TooLarge               bool
	MissingTrailingNewline bool
}

// FileRange is one bounded byte window of a regular file. Size is the total
// file size after the read; EOF means the window reached the end.
type FileRange struct {
	Path   string
	Offset int64
	Data   []byte
	Size   int64
	EOF    bool
	ETag   string
}

// Stat is metadata for one path. ETag is opaque and safe to pass back to Write.
// ResolvedPath is the canonical worktree-relative path after contained
// symlinks are followed, so grant checks cannot be bypassed by a link.
type Stat struct {
	Path             string
	Kind             Kind
	Size             int64
	ETag             string
	ModifiedAtMillis *int64
	ResolvedPath     string
}

// WritePrecondition is the optimistic-concurrency mode for Write.
type WritePrecondition uint8

const (
	// WriteUnconditional overwrites whatever is at the path.
	WriteUnconditional WritePrecondition = iota
	// WriteCreate requires the path to be absent.
	WriteCreate
	// WriteMatch requires the current ETag to equal ExpectedETag.
	WriteMatch
)

// WriteOptions configures Write.
type WriteOptions struct {
	Precondition WritePrecondition
	ExpectedETag string
	// Sync calls File.Sync before the rename. The default is false.
	Sync bool
}

// WriteResult is the outcome of a successful Write.
type WriteResult struct {
	Size int64
	ETag string
}

// RemoveOptions configures Remove.
type RemoveOptions struct {
	// Recursive removes a directory and its descendants.
	Recursive bool
	// MissingOK makes a missing target a success instead of ErrNotFound.
	MissingOK bool
}

// CopyOptions configures Copy.
type CopyOptions struct {
	// FollowSymlinks is false by default: contained relative links are copied
	// as links; absolute or escaping links fail with ErrSymlink.
	FollowSymlinks bool
}

// WatchMode selects the watch backend for a subscription.
type WatchMode uint8

const (
	// WatchAuto chooses native where safe and polling elsewhere.
	WatchAuto WatchMode = iota
	// WatchNative requires the native backend.
	WatchNative
	// WatchPoll forces polling.
	WatchPoll
)

func (m WatchMode) String() string {
	switch m {
	case WatchAuto:
		return "auto"
	case WatchNative:
		return "native"
	case WatchPoll:
		return "poll"
	default:
		return "unknown"
	}
}

// WatchOptions configures one Subscription. Roots are workspace-relative; an
// empty list means the workspace root only.
type WatchOptions struct {
	Roots        []string
	Mode         WatchMode
	Debounce     time.Duration
	MaxPaths     int
	PollInterval time.Duration
}

// ChangeBatch is one watch delivery. Rescan supersedes Paths and asks the
// consumer to reconcile broadly.
type ChangeBatch struct {
	Paths  []string
	Rescan bool
}

// RootUpdate reports the outcome of a root update.
type RootUpdate struct {
	Bound   int
	Missing []string
	Dropped []string
}

// WatchStats is a point-in-time subscription summary for diagnostics.
type WatchStats struct {
	Mode          WatchMode
	Roots         int
	NativeWatches int
	PollRoots     int
	Pending       int
	Fallbacks     int
}

func int64Ptr(value int64) *int64 { return &value }
