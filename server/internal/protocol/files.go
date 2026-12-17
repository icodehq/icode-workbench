package protocol

// MaxFileTextBytes is the largest UTF-8 text body the file APIs read or write.
const MaxFileTextBytes = 2 << 20

// FileListParams lists one page of a directory inside a worktree. Path is
// relative to the worktree root and empty for the root itself. The Hide flags
// keep the zero value backward-compatible: old clients see every entry.
type FileListParams struct {
	WorktreeID   string `json:"worktreeId"`
	Path         string `json:"path,omitempty"`
	Offset       int    `json:"offset,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	HideIgnored  bool   `json:"hideIgnored,omitempty"`
	HideDotfiles bool   `json:"hideDotfiles,omitempty"`
	Sort         string `json:"sort,omitempty"`
	Direction    string `json:"direction,omitempty"`
	Revision     string `json:"revision,omitempty"`
}

// FileEntry is one directory entry. Size is nil for directories and when the
// host cannot report it.
type FileEntry struct {
	Name             string `json:"name"`
	Path             string `json:"path"`
	Kind             string `json:"kind"`
	Size             *int64 `json:"size,omitempty"`
	ModifiedAtMillis *int64 `json:"modifiedAtMillis,omitempty"`
	Ignored          bool   `json:"ignored,omitempty"`
}

// FileListing is one directory read page. Total counts matching entries before
// pagination; Truncated means another page follows.
type FileListing struct {
	Path      string      `json:"path"`
	Entries   []FileEntry `json:"entries"`
	Truncated bool        `json:"truncated"`
	Total     int         `json:"total,omitempty"`
	Revision  string      `json:"revision,omitempty"`
	Stale     bool        `json:"stale,omitempty"`
}

// FileIndexParams asks the host for one worktree's bounded recursive index.
// Query, Scope, and Limit ask the host to filter in memory and return only
// matching paths; an empty Query preserves the legacy full-index response.
type FileIndexParams struct {
	WorktreeID   string `json:"worktreeId"`
	HideIgnored  bool   `json:"hideIgnored,omitempty"`
	HideDotfiles bool   `json:"hideDotfiles,omitempty"`
	Query        string `json:"query,omitempty"`
	Scope        string `json:"scope,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Force        bool   `json:"force,omitempty"`
}

// FileIndexResult is the host's cached recursive file listing. BuiltAt is
// epoch milliseconds so clients can share the host's freshness window.
// Filtered marks a host-filtered Query response; Total counts matches before
// Limit; IndexTruncated reports that the index hit its crawl budget.
type FileIndexResult struct {
	Paths          []string `json:"paths"`
	Total          int      `json:"total,omitempty"`
	Truncated      bool     `json:"truncated"`
	IndexTruncated bool     `json:"indexTruncated,omitempty"`
	Filtered       bool     `json:"filtered,omitempty"`
	Revision       string   `json:"revision,omitempty"`
	BuiltAt        int64    `json:"builtAt"`
}

// FileReadParams reads one worktree-relative file.
type FileReadParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
}

// FileContent is one file read. Data is absent for binary and too-large
// files; no absolute host path is returned.
type FileContent struct {
	Path                   string `json:"path"`
	Data                   string `json:"data,omitempty"`
	Size                   int64  `json:"size"`
	ETag                   string `json:"etag,omitempty"`
	Binary                 bool   `json:"binary"`
	TooLarge               bool   `json:"tooLarge"`
	MissingTrailingNewline bool   `json:"missingTrailingNewline"`
}

// FilePreviewParams reads one bounded raster image for a preview.
type FilePreviewParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
}

// FilePreviewResult carries a raster preview as base64. At most 4 MiB raw,
// which is ~5.33 MiB base64 and fits MaxControlBytes.
type FilePreviewResult struct {
	Path    string `json:"path"`
	DataB64 string `json:"dataB64,omitempty"`
	Size    int64  `json:"size"`
	ETag    string `json:"etag,omitempty"`
}

// MaxFileRangeBytes bounds one decoded file range. 4 MiB becomes ~5.33 MiB
// as base64 and fits MaxControlBytes.
const MaxFileRangeBytes = 4 << 20

// MaxFileDownloadBytes bounds one raw file download. The API streams it in
// range-sized chunks, so memory stays bounded while disk stays the only cost.
const MaxFileDownloadBytes = 1 << 30

// FileRangeParams reads one bounded byte window for a paged preview.
type FileRangeParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
	Offset     int64  `json:"offset"`
	Length     int64  `json:"length"`
}

// FileRangeResult carries a byte window as base64. Length is the actual bytes
// read; EOF means the window reached the end of the file.
type FileRangeResult struct {
	Path    string `json:"path"`
	Offset  int64  `json:"offset"`
	Length  int64  `json:"length"`
	Size    int64  `json:"size"`
	EOF     bool   `json:"eof"`
	DataB64 string `json:"dataB64,omitempty"`
	ETag    string `json:"etag,omitempty"`
}

// File write preconditions mirror the editor's optimistic-concurrency modes.
const (
	// FileWriteOverwrite replaces whatever is at the path.
	FileWriteOverwrite = "overwrite"
	// FileWriteCreate requires the path to be absent.
	FileWriteCreate = "create"
	// FileWriteMatch requires the current ETag to equal ExpectedETag.
	FileWriteMatch = "match"
)

// FileWriteParams writes one UTF-8 text file. Precondition is empty for an
// unconditional overwrite.
type FileWriteParams struct {
	WorktreeID   string `json:"worktreeId"`
	Path         string `json:"path"`
	Data         string `json:"data"`
	Precondition string `json:"precondition,omitempty"`
	ExpectedETag string `json:"expectedEtag,omitempty"`
}

// FileWriteResult is the new file metadata after a successful write.
type FileWriteResult struct {
	Size int64  `json:"size"`
	ETag string `json:"etag,omitempty"`
}

// FileStatParams reads one path's metadata without its content.
type FileStatParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
}

// FileStatResult is one path's metadata. ETag is opaque and safe to pass back
// as a write precondition.
type FileStatResult struct {
	Path             string `json:"path"`
	Kind             string `json:"kind"`
	Size             int64  `json:"size"`
	ETag             string `json:"etag,omitempty"`
	ModifiedAtMillis *int64 `json:"modifiedAtMillis,omitempty"`
	// ResolvedPath is the canonical worktree-relative path after contained
	// symlinks are followed. Older hosts omit it.
	ResolvedPath string `json:"resolvedPath,omitempty"`
}

// FileCreateParams creates one empty file or directory. It never overwrites.
type FileCreateParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
	Kind       string `json:"kind"`
}

// FileCreateResult is the created entry.
type FileCreateResult struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
	ETag string `json:"etag,omitempty"`
}

// FileRenameParams renames or moves one path inside a worktree.
type FileRenameParams struct {
	WorktreeID string `json:"worktreeId"`
	From       string `json:"from"`
	To         string `json:"to"`
}

// FileRenameResult echoes a successful rename.
type FileRenameResult struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// FilePair is one source/destination transfer.
type FilePair struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// FilePairsParams moves or copies a batch of paths.
type FilePairsParams struct {
	WorktreeID string     `json:"worktreeId"`
	Items      []FilePair `json:"items"`
}

// FileMutationEntry is one per-path batch outcome.
type FileMutationEntry struct {
	Path    string `json:"path,omitempty"`
	From    string `json:"from,omitempty"`
	To      string `json:"to,omitempty"`
	OK      bool   `json:"ok"`
	Skipped bool   `json:"skipped,omitempty"`
	Code    string `json:"code,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// FileBatchResult is the ordered per-path outcome of a batch operation.
type FileBatchResult struct {
	Results []FileMutationEntry `json:"results"`
}

// FileRemoveParams permanently removes paths. Directories are removed
// recursively; missing paths succeed when MissingOK is set.
type FileRemoveParams struct {
	WorktreeID string   `json:"worktreeId"`
	Paths      []string `json:"paths"`
	MissingOK  bool     `json:"missingOk,omitempty"`
}

// File copy-path formats.
const (
	FileCopyPathAbsolute = "absolute"
	FileCopyPathRelative = "relative"
)

// FileCopyPathsParams spells paths for the clipboard. Absolute paths are host
// absolute; relative paths are worktree-relative.
type FileCopyPathsParams struct {
	WorktreeID string   `json:"worktreeId"`
	Paths      []string `json:"paths"`
	Format     string   `json:"format,omitempty"`
}

// FileCopyPathsResult carries the requested spellings.
type FileCopyPathsResult struct {
	Paths []string `json:"paths"`
}

// FileTrashParams moves paths into the OS trash.
type FileTrashParams struct {
	WorktreeID             string   `json:"worktreeId"`
	Paths                  []string `json:"paths"`
	AllowPermanentFallback bool     `json:"allowPermanentFallback,omitempty"`
}

// FileTrashEntry is one stored or permanently deleted path.
type FileTrashEntry struct {
	Path       string `json:"path"`
	Kind       string `json:"kind"`
	Restorable bool   `json:"restorable"`
	Permanent  bool   `json:"permanent,omitempty"`
}

// FileTrashResult is one trash request outcome.
type FileTrashResult struct {
	OperationID           string              `json:"operationId,omitempty"`
	CreatedAtMillis       int64               `json:"createdAtMillis,omitempty"`
	Entries               []FileTrashEntry    `json:"entries"`
	Results               []FileMutationEntry `json:"results"`
	PermanentFallbackUsed bool                `json:"permanentFallbackUsed,omitempty"`
}

// FileRestoreTrashParams restores one trash operation.
type FileRestoreTrashParams struct {
	WorktreeID  string `json:"worktreeId"`
	OperationID string `json:"operationId"`
}

// FileRestoreTrashResult is the per-path restore outcome.
type FileRestoreTrashResult struct {
	Results []FileMutationEntry `json:"results"`
}

// FileTrashOperation is one restorable operation.
type FileTrashOperation struct {
	OperationID     string           `json:"operationId"`
	CreatedAtMillis int64            `json:"createdAtMillis"`
	Entries         []FileTrashEntry `json:"entries"`
}

// FileTrashListResult lists restorable operations for a worktree.
type FileTrashListResult struct {
	Operations []FileTrashOperation `json:"operations"`
}

// GitStatusParams reads one worktree's change snapshot.
type GitStatusParams struct {
	WorktreeID   string `json:"worktreeId"`
	IncludeStats bool   `json:"includeStats,omitempty"`
}

// GitStatusEntry is one changed path in one area.
type GitStatusEntry struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Code      string `json:"code"`
	Area      string `json:"area"`
	Status    string `json:"status"`
	Additions *int   `json:"additions,omitempty"`
	Deletions *int   `json:"deletions,omitempty"`
	Binary    bool   `json:"binary,omitempty"`
}

// GitStatusResult is a worktree's read-only Git status.
type GitStatusResult struct {
	Branch       string           `json:"branch,omitempty"`
	HeadOID      string           `json:"headOid,omitempty"`
	Upstream     string           `json:"upstream,omitempty"`
	Ahead        int              `json:"ahead"`
	Behind       int              `json:"behind"`
	Staged       []GitStatusEntry `json:"staged"`
	Unstaged     []GitStatusEntry `json:"unstaged"`
	Untracked    []GitStatusEntry `json:"untracked"`
	Conflicted   []GitStatusEntry `json:"conflicted"`
	Clean        bool             `json:"clean"`
	StatusLength int              `json:"statusLength"`
	DidHitLimit  bool             `json:"didHitLimit,omitempty"`
	Revision     string           `json:"revision,omitempty"`
}

// GitCheckIgnoreParams asks which paths Git would ignore.
type GitCheckIgnoreParams struct {
	WorktreeID string   `json:"worktreeId"`
	Paths      []string `json:"paths"`
}

// GitCheckIgnoreResult carries the ignored subset.
type GitCheckIgnoreResult struct {
	Ignored []string `json:"ignored"`
}

// FileWatchParams starts one worktree file watch stream.
type FileWatchParams struct {
	StreamID   string   `json:"streamId"`
	WorktreeID string   `json:"worktreeId"`
	Roots      []string `json:"roots,omitempty"`
}

// FileWatchResult acknowledges a watch and reports its backend.
type FileWatchResult struct {
	Mode string `json:"mode"`
}

// FileWatchRootsParams updates the watched roots of a stream.
type FileWatchRootsParams struct {
	StreamID string   `json:"streamId"`
	Roots    []string `json:"roots"`
}

// FileWatchRootsResult reports how roots were applied.
type FileWatchRootsResult struct {
	Bound   int      `json:"bound"`
	Missing []string `json:"missing,omitempty"`
	Dropped []string `json:"dropped,omitempty"`
}

// FileWatchChanged is one coalesced file change batch.
type FileWatchChanged struct {
	WorktreeID string   `json:"worktreeId"`
	Paths      []string `json:"paths"`
	Rescan     bool     `json:"rescan,omitempty"`
	Revision   int64    `json:"revision"`
}

// FileSearchParams runs one bounded worktree text search.
type FileSearchParams struct {
	WorktreeID    string   `json:"worktreeId"`
	SearchID      string   `json:"searchId,omitempty"`
	Query         string   `json:"query"`
	CaseSensitive bool     `json:"caseSensitive,omitempty"`
	WholeWord     bool     `json:"wholeWord,omitempty"`
	Regex         bool     `json:"regex,omitempty"`
	Include       []string `json:"include,omitempty"`
	Exclude       []string `json:"exclude,omitempty"`
	Limit         int      `json:"limit,omitempty"`
	MaxFiles      int      `json:"maxFiles,omitempty"`
}

// FileSearchMatch is one line match with 1-based positions.
type FileSearchMatch struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Column int    `json:"column"`
	Text   string `json:"text"`
}

// FileSearchResult is a bounded search result.
type FileSearchResult struct {
	Matches      []FileSearchMatch `json:"matches"`
	Truncated    bool              `json:"truncated"`
	Cancelled    bool              `json:"cancelled"`
	ScannedFiles int               `json:"scannedFiles"`
}

// FileSearchCancelParams cancels one in-flight search.
type FileSearchCancelParams struct {
	WorktreeID string `json:"worktreeId"`
	SearchID   string `json:"searchId"`
}

// FileSearchCancelResult reports whether a search was found.
type FileSearchCancelResult struct {
	Cancelled bool `json:"cancelled"`
}

// FileReplaceParams performs literal replacement over displayed paths.
type FileReplaceParams struct {
	WorktreeID    string   `json:"worktreeId"`
	Query         string   `json:"query"`
	Replacement   string   `json:"replacement"`
	CaseSensitive bool     `json:"caseSensitive,omitempty"`
	WholeWord     bool     `json:"wholeWord,omitempty"`
	Regex         bool     `json:"regex,omitempty"`
	Paths         []string `json:"paths,omitempty"`
	Limit         int      `json:"limit,omitempty"`
}

// FileReplaceEntry is one file's replacement outcome.
type FileReplaceEntry struct {
	Path         string `json:"path"`
	OK           bool   `json:"ok"`
	Replacements int    `json:"replacements"`
	Code         string `json:"code,omitempty"`
	Detail       string `json:"detail,omitempty"`
}

// FileReplaceResult is the aggregate replacement report.
type FileReplaceResult struct {
	Files        int                `json:"files"`
	Replacements int                `json:"replacements"`
	Results      []FileReplaceEntry `json:"results"`
	Truncated    bool               `json:"truncated,omitempty"`
}

// GitDiffParams reads one path's working-tree patch.
type GitDiffParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
	Scope      string `json:"scope,omitempty"`
}

// GitDiffResult is a bounded unified patch.
type GitDiffResult struct {
	Patch     string `json:"patch"`
	Truncated bool   `json:"truncated"`
	Binary    bool   `json:"binary,omitempty"`
	Additions *int   `json:"additions,omitempty"`
	Deletions *int   `json:"deletions,omitempty"`
}

// GitFileAtRevisionParams reads one file from a revision.
type GitFileAtRevisionParams struct {
	WorktreeID string `json:"worktreeId"`
	Rev        string `json:"rev,omitempty"`
	Path       string `json:"path"`
}

// GitFileAtRevisionResult is one revision's file content.
type GitFileAtRevisionResult struct {
	Rev      string `json:"rev"`
	OID      string `json:"oid"`
	Text     string `json:"text,omitempty"`
	Binary   bool   `json:"binary"`
	TooLarge bool   `json:"tooLarge"`
}

// GitApplyPatchParams applies one single-file patch.
type GitApplyPatchParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
	Patch      string `json:"patch"`
	Mode       string `json:"mode"`
}

// GitApplyPatchResult echoes the applied mode.
type GitApplyPatchResult struct {
	Path string `json:"path"`
	Mode string `json:"mode"`
}

// GitBlameParams blames one working-tree path.
type GitBlameParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
}

// GitBlameLine is one blamed line.
type GitBlameLine struct {
	Line       int    `json:"line"`
	OID        string `json:"oid"`
	Author     string `json:"author"`
	AuthorTime int64  `json:"authorTime"`
	Summary    string `json:"summary"`
	Committed  bool   `json:"committed"`
}

// GitBlameResult is a bounded blame listing.
type GitBlameResult struct {
	Lines     []GitBlameLine `json:"lines"`
	Truncated bool           `json:"truncated"`
}

// GitLogParams reads one page of history.
type GitLogParams struct {
	WorktreeID string `json:"worktreeId"`
	Limit      int    `json:"limit,omitempty"`
	Skip       int    `json:"skip,omitempty"`
	Ref        string `json:"ref,omitempty"`
	Path       string `json:"path,omitempty"`
}

// GitLogEntry is one commit in a log page.
type GitLogEntry struct {
	OID         string   `json:"oid"`
	ShortOID    string   `json:"shortOid"`
	Parents     []string `json:"parents,omitempty"`
	Author      string   `json:"author"`
	AuthorEmail string   `json:"authorEmail,omitempty"`
	AuthoredAt  int64    `json:"authoredAt"`
	Refs        []string `json:"refs,omitempty"`
	Subject     string   `json:"subject"`
}

// GitLogResult is a page of history plus branch context.
type GitLogResult struct {
	Branch   string        `json:"branch,omitempty"`
	HeadOID  string        `json:"headOid,omitempty"`
	Upstream string        `json:"upstream,omitempty"`
	Ahead    int           `json:"ahead"`
	Behind   int           `json:"behind"`
	Commits  []GitLogEntry `json:"commits"`
	HasMore  bool          `json:"hasMore"`
	NextSkip int           `json:"nextSkip"`
}

// GitCommitDetailParams reads one commit's metadata and files.
type GitCommitDetailParams struct {
	WorktreeID string `json:"worktreeId"`
	OID        string `json:"oid"`
	Parent     string `json:"parent,omitempty"`
}

// GitCommitFile is one changed file in a commit.
type GitCommitFile struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"`
	Additions *int   `json:"additions,omitempty"`
	Deletions *int   `json:"deletions,omitempty"`
	Binary    bool   `json:"binary,omitempty"`
}

// GitCommitDetailResult is one commit's metadata and changed files.
type GitCommitDetailResult struct {
	OID         string          `json:"oid"`
	ShortOID    string          `json:"shortOid"`
	Parents     []string        `json:"parents,omitempty"`
	Author      string          `json:"author"`
	AuthorEmail string          `json:"authorEmail,omitempty"`
	AuthoredAt  int64           `json:"authoredAt"`
	Subject     string          `json:"subject"`
	Body        string          `json:"body,omitempty"`
	ParentOID   string          `json:"parentOid,omitempty"`
	Files       []GitCommitFile `json:"files"`
	Additions   int             `json:"additions"`
	Deletions   int             `json:"deletions"`
	Truncated   bool            `json:"truncated"`
}

// GitRevisionDiffParams compares one path between two revisions.
type GitRevisionDiffParams struct {
	WorktreeID string `json:"worktreeId"`
	From       string `json:"from"`
	To         string `json:"to"`
	Path       string `json:"path"`
	OldPath    string `json:"oldPath,omitempty"`
}

// MaxUploadChunkBytes bounds one raw upload chunk. Base64 expands 1 MiB to
// ~1.33 MiB, safely under MaxControlBytes.
const MaxUploadChunkBytes = 1 << 20

// MaxFileUploadBytes bounds one chunked upload file.
const MaxFileUploadBytes = int64(4) << 30

// FileUploadBeginParams starts a chunked upload into an existing directory.
// Directory is worktree-relative and empty for the worktree root.
type FileUploadBeginParams struct {
	WorktreeID string `json:"worktreeId"`
	Directory  string `json:"directory"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
}

// FileUploadBeginResult identifies a new upload session.
type FileUploadBeginResult struct {
	UploadID  string `json:"uploadId"`
	ChunkSize int    `json:"chunkSize"`
}

// FileUploadChunkParams appends one raw chunk carried as base64.
type FileUploadChunkParams struct {
	WorktreeID string `json:"worktreeId"`
	UploadID   string `json:"uploadId"`
	Offset     int64  `json:"offset"`
	Data       string `json:"data"`
}

// FileUploadChunkResult confirms how many bytes are durably received.
type FileUploadChunkResult struct {
	Received int64 `json:"received"`
}

// FileUploadCompleteParams finishes one upload and moves it into place under a
// non-conflicting name.
type FileUploadCompleteParams struct {
	WorktreeID string `json:"worktreeId"`
	UploadID   string `json:"uploadId"`
}

// FileUploadCompleteResult is the final worktree-relative path. Renamed is true
// when a sibling with the requested name already existed.
type FileUploadCompleteResult struct {
	Path    string `json:"path"`
	Renamed bool   `json:"renamed"`
	Size    int64  `json:"size"`
}

// FileUploadAbortParams discards an upload and its staged bytes.
type FileUploadAbortParams struct {
	WorktreeID string `json:"worktreeId"`
	UploadID   string `json:"uploadId"`
}
