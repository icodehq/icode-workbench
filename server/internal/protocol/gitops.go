package protocol

// GitPathTarget selects one path for a batch staging or discard operation.
type GitPathTarget struct {
	Path       string `json:"path"`
	OldPath    string `json:"oldPath,omitempty"`
	Area       string `json:"area"`
	Status     string `json:"status,omitempty"`
	Conflicted bool   `json:"conflicted,omitempty"`
}

// GitPathsParams stages or unstages one batch of paths.
type GitPathsParams struct {
	WorktreeID string          `json:"worktreeId"`
	Targets    []GitPathTarget `json:"targets"`
}

// GitDiscardParams discards one batch of paths against a status snapshot.
type GitDiscardParams struct {
	WorktreeID       string          `json:"worktreeId"`
	Targets          []GitPathTarget `json:"targets"`
	ExpectedRevision string          `json:"expectedRevision,omitempty"`
}

// GitPathOutcome is one path's batch result.
type GitPathOutcome struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Outcome string `json:"outcome"`
	Reason  string `json:"reason,omitempty"`
}

// GitBatchResult summarizes a path batch.
type GitBatchResult struct {
	Outcomes []GitPathOutcome `json:"outcomes"`
	Applied  int              `json:"applied"`
	Skipped  int              `json:"skipped"`
	Failed   int              `json:"failed"`
}

// GitResolveConflictParams stages one conflicted path after resolution.
type GitResolveConflictParams struct {
	WorktreeID string `json:"worktreeId"`
	Path       string `json:"path"`
}

// GitCommitParams creates a commit from the index.
type GitCommitParams struct {
	WorktreeID string `json:"worktreeId"`
	Message    string `json:"message"`
	All        bool   `json:"all,omitempty"`
	SignOff    bool   `json:"signOff,omitempty"`
	AllowEmpty bool   `json:"allowEmpty,omitempty"`
	NoVerify   bool   `json:"noVerify,omitempty"`
}

// GitCommitResult is the created commit.
type GitCommitResult struct {
	OID      string `json:"oid"`
	ShortOID string `json:"shortOid"`
	Subject  string `json:"subject"`
	Files    int    `json:"files"`
}

// GitAmendParams rewrites the last commit. An empty message keeps the message.
type GitAmendParams struct {
	WorktreeID string `json:"worktreeId"`
	Message    string `json:"message,omitempty"`
	Sign       bool   `json:"sign,omitempty"`
}

// GitRemote is one configured remote with credentials redacted.
type GitRemote struct {
	Name     string `json:"name"`
	FetchURL string `json:"fetchUrl"`
	PushURL  string `json:"pushUrl"`
}

// GitRemotesResult lists configured remotes.
type GitRemotesResult struct {
	Remotes []GitRemote `json:"remotes"`
}

// GitFetchParams fetches one remote (or the default remote when empty).
type GitFetchParams struct {
	WorktreeID string `json:"worktreeId"`
	Remote     string `json:"remote,omitempty"`
}

// GitPullParams pulls the current branch's upstream.
type GitPullParams struct {
	WorktreeID string `json:"worktreeId"`
	Rebase     bool   `json:"rebase,omitempty"`
}

// GitPushParams pushes the current branch to its upstream.
type GitPushParams struct {
	WorktreeID string `json:"worktreeId"`
}

// GitPushToParams pushes a branch to a chosen remote branch.
type GitPushToParams struct {
	WorktreeID   string `json:"worktreeId"`
	Remote       string `json:"remote"`
	LocalBranch  string `json:"localBranch,omitempty"`
	RemoteBranch string `json:"remoteBranch"`
}

// GitUpstreamResult reports the branch/upstream after a network operation.
type GitUpstreamResult struct {
	Branch       string `json:"branch,omitempty"`
	Upstream     string `json:"upstream,omitempty"`
	Remote       string `json:"remote,omitempty"`
	RemoteBranch string `json:"remoteBranch,omitempty"`
}

// GitMergeParams merges one ref into the worktree.
type GitMergeParams struct {
	WorktreeID string `json:"worktreeId"`
	Ref        string `json:"ref"`
}

// GitPickParams applies one commit (cherry-pick or revert).
type GitPickParams struct {
	WorktreeID string `json:"worktreeId"`
	OID        string `json:"oid"`
}

// GitResetParams moves HEAD to a commit.
type GitResetParams struct {
	WorktreeID string `json:"worktreeId"`
	OID        string `json:"oid"`
	Mode       string `json:"mode,omitempty"`
}

// GitResetResult is the new HEAD after a reset.
type GitResetResult struct {
	OID    string `json:"oid"`
	Branch string `json:"branch,omitempty"`
}

// GitOperationParams addresses the worktree's in-progress operation.
type GitOperationParams struct {
	WorktreeID string `json:"worktreeId"`
}

// GitOperationStatusResult reports the in-progress operation kind.
type GitOperationStatusResult struct {
	Operation string `json:"operation"`
}

// GitAbortResult reports which operation was aborted.
type GitAbortResult struct {
	Operation string `json:"operation"`
}

// GitIntegrationResult reports merge/cherry-pick/revert/continue outcomes.
type GitIntegrationResult struct {
	Conflict bool     `json:"conflict"`
	Files    []string `json:"files,omitempty"`
	HeadOID  string   `json:"headOid,omitempty"`
}
