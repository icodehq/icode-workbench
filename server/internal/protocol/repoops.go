package protocol

import (
	"fmt"
	"log/slog"
)

// FsBrowseParams asks a host to list the directories under Path. An empty Path
// starts at the host user's home directory.
type FsBrowseParams struct {
	Path       string `json:"path,omitempty"`
	ShowHidden bool   `json:"showHidden,omitempty"`
}

// FsEntry is one directory in a browse result. HasGit reports a `.git` entry
// directly inside it, so the picker can mark repositories without opening them.
type FsEntry struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	HasGit bool   `json:"hasGit"`
}

// FsBrowseResult is one directory listing. Parent is empty at a filesystem
// root; Home is the host user's home directory.
type FsBrowseResult struct {
	Path      string    `json:"path"`
	Parent    string    `json:"parent"`
	Home      string    `json:"home"`
	Entries   []FsEntry `json:"entries"`
	Truncated bool      `json:"truncated"`
}

// RepoInspectParams asks a host to classify a candidate folder.
type RepoInspectParams struct {
	Path string `json:"path"`
}

// RepoIdentityState is the effective Git author identity for a folder that has
// no commit yet.
type RepoIdentityState struct {
	Configured bool   `json:"configured"`
	Name       string `json:"name"`
	Email      string `json:"email"`
}

// RepoPathCandidate is a repository found directly inside a parent folder.
type RepoPathCandidate struct {
	Path        string `json:"path"`
	DisplayName string `json:"displayName"`
}

// RepoInspection describes what a folder is and what the client can do with
// it. Kind is "repository", "unborn", "gitless", or "parent".
type RepoInspection struct {
	Kind          string              `json:"kind"`
	Path          string              `json:"path"`
	Root          string              `json:"root"`
	CurrentBranch string              `json:"currentBranch"`
	HasCommit     bool                `json:"hasCommit"`
	Detached      bool                `json:"detached"`
	Repositories  []RepoPathCandidate `json:"repositories,omitempty"`
	Identity      RepoIdentityState   `json:"identity"`
	CanInitialize bool                `json:"canInitialize"`
	BlockedReason string              `json:"blockedReason,omitempty"`
}

// RepoIdentityInput is an author identity supplied when Git has none.
type RepoIdentityInput struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// RepoInitParams registers a folder and starts its background preparation.
type RepoInitParams struct {
	StreamID      string             `json:"streamId"`
	Path          string             `json:"path"`
	Name          string             `json:"name,omitempty"`
	DefaultBranch string             `json:"defaultBranch,omitempty"`
	Identity      *RepoIdentityInput `json:"identity,omitempty"`
}

// RepoRetryParams restarts a failed preparation.
type RepoRetryParams struct {
	StreamID string             `json:"streamId"`
	RepoID   string             `json:"repoId"`
	Identity *RepoIdentityInput `json:"identity,omitempty"`
}

// RepoProgress is one advisory progress frame for a repository operation.
type RepoProgress struct {
	Phase        string `json:"phase"`
	Percent      *int   `json:"percent,omitempty"`
	Detail       string `json:"detail,omitempty"`
	ObjectsDone  *int   `json:"objectsDone,omitempty"`
	ObjectsTotal *int   `json:"objectsTotal,omitempty"`
}

// RepoCloneAuth is one transient authentication input for a clone attempt.
type RepoCloneAuth struct {
	Kind      string `json:"kind"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
	AttemptID string `json:"attemptId,omitempty"`
}

// The password is intentionally redacted from every formatting and logging
// path. JSON marshaling still carries it because the host needs it once.
func (a RepoCloneAuth) String() string {
	return fmt.Sprintf("RepoCloneAuth{kind:%s username:%s password:***}", a.Kind, a.Username)
}

func (a RepoCloneAuth) GoString() string { return a.String() }

func (a RepoCloneAuth) Format(state fmt.State, verb rune) {
	_, _ = fmt.Fprint(state, a.String())
}

func (a RepoCloneAuth) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("kind", a.Kind),
		slog.String("username", a.Username),
		slog.String("password", "***"),
	)
}

// RepoCloneParams starts a clone operation.
type RepoCloneParams struct {
	StreamID string         `json:"streamId"`
	URL      string         `json:"url"`
	Parent   string         `json:"parent"`
	Name     string         `json:"name"`
	Auth     *RepoCloneAuth `json:"auth,omitempty"`
}

// RepoPreparationSnapshot is a repository's durable preparation state.
type RepoPreparationSnapshot struct {
	State    string `json:"state"`
	Phase    string `json:"phase"`
	Detail   string `json:"detail"`
	Error    string `json:"error,omitempty"`
	Attempts int    `json:"attempts"`
}

// RepoOperationAccepted acknowledges an asynchronously started operation.
type RepoOperationAccepted struct {
	StreamID   string        `json:"streamId"`
	Repository *RepoSnapshot `json:"repository,omitempty"`
}

// RepoOperationStatusParams asks for the durable state of an operation.
type RepoOperationStatusParams struct {
	StreamID string `json:"streamId"`
}

// RepoOperationError is a stable operation failure.
type RepoOperationError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Detail  string `json:"detail,omitempty"`
}

// RepoCredentialOutcome reports whether a clone used a saveable credential.
type RepoCredentialOutcome struct {
	Used        bool   `json:"used"`
	Persistence string `json:"persistence"`
}

// RepoOperationStatus is the terminal (or current) state of an operation.
type RepoOperationStatus struct {
	StreamID         string                 `json:"streamId"`
	Operation        string                 `json:"operation"`
	State            string                 `json:"state"`
	Repository       *RepoSnapshot          `json:"repository,omitempty"`
	Path             string                 `json:"path,omitempty"`
	Destination      string                 `json:"destination,omitempty"`
	Unborn           bool                   `json:"unborn"`
	Initialized      bool                   `json:"initialized"`
	CommittedFiles   int                    `json:"committedFiles"`
	CreatedGitignore bool                   `json:"createdGitignore"`
	Credential       *RepoCredentialOutcome `json:"credential,omitempty"`
	Error            *RepoOperationError    `json:"error,omitempty"`
	Cleanup          string                 `json:"cleanup,omitempty"`
	Progress         *RepoProgress          `json:"progress,omitempty"`
}

// RepoCredentialPersistParams saves or skips a pending clone credential.
type RepoCredentialPersistParams struct {
	OperationID string `json:"operationId,omitempty"`
	RepoID      string `json:"repoId,omitempty"`
	Mode        string `json:"mode"`
	SSHURL      string `json:"sshUrl,omitempty"`
}

// RepoCredentialPersistResult is the chosen persistence outcome.
type RepoCredentialPersistResult struct {
	Status string `json:"status"`
}

// SSHScopeParams names exactly one SSH scope.
type SSHScopeParams struct {
	RepoID    string `json:"repoId,omitempty"`
	AttemptID string `json:"attemptId,omitempty"`
}

// SSHKeyInfo is one repo-scoped public key.
type SSHKeyInfo struct {
	Path        string `json:"path"`
	Type        string `json:"type"`
	Fingerprint string `json:"fingerprint"`
	PublicKey   string `json:"publicKey"`
}

// SSHStatus describes the SSH setup for a scope.
type SSHStatus struct {
	SSHAvailable     bool         `json:"sshAvailable"`
	KeygenAvailable  bool         `json:"keygenAvailable"`
	KeyscanAvailable bool         `json:"keyscanAvailable"`
	AgentAvailable   bool         `json:"agentAvailable"`
	AgentIdentities  *int         `json:"agentIdentities,omitempty"`
	Home             string       `json:"home"`
	KeyPath          string       `json:"keyPath"`
	KnownHostsPath   string       `json:"knownHostsPath"`
	KeyExists        bool         `json:"keyExists"`
	Keys             []SSHKeyInfo `json:"keys"`
	SSHPath          string       `json:"sshPath"`
	KeygenPath       string       `json:"keygenPath"`
	KeyscanPath      string       `json:"keyscanPath"`
}

// SSHGenerateParams creates a scoped key; consent must be true.
type SSHGenerateParams struct {
	SSHScopeParams
	Consent bool `json:"consent"`
}

// SSHGenerateResult is a generated or existing key.
type SSHGenerateResult struct {
	Status    string `json:"status"`
	KeyPath   string `json:"keyPath"`
	PublicKey string `json:"publicKey"`
}

// SSHTestParams tests a clone URL against a scope.
type SSHTestParams struct {
	SSHScopeParams
	URL string `json:"url"`
}

// SSHFingerprint is one host key.
type SSHFingerprint struct {
	Type        string `json:"type"`
	Fingerprint string `json:"fingerprint"`
}

// SSHTestResult is the host-key/auth/network outcome.
type SSHTestResult struct {
	Status       string           `json:"status"`
	Host         string           `json:"host,omitempty"`
	Port         int              `json:"port,omitempty"`
	Fingerprints []SSHFingerprint `json:"fingerprints,omitempty"`
	Reason       string           `json:"reason,omitempty"`
	Detail       string           `json:"detail,omitempty"`
}

// SSHTrustParams writes matching host keys into the scope's known_hosts.
type SSHTrustParams struct {
	SSHScopeParams
	Host         string   `json:"host"`
	Port         int      `json:"port"`
	Fingerprints []string `json:"fingerprints"`
}

// SSHTrustResult reports the trust outcome.
type SSHTrustResult struct {
	Status string `json:"status"`
}

// RepoRemoveResult acknowledges a repository unregistration. Files on disk are
// deliberately kept.
type RepoRemoveResult struct {
	RepoID string `json:"repoId"`
}
