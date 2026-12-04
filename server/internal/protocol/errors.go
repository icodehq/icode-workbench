package protocol

import "errors"

// Stable application error codes. They are carried in ErrorData.Code and are
// safe to expose to clients.
const (
	ErrUnauthorized        = "unauthorized"
	ErrForbidden           = "forbidden"
	ErrHostOffline         = "host_offline"
	ErrHostTimeout         = "host_timeout"
	ErrHostBusy            = "host_busy"
	ErrAPIBusy             = "api_busy"
	ErrAPIOffline          = "api_offline"
	ErrInvalidRequest      = "invalid_request"
	ErrSessionNotFound     = "session_not_found"
	ErrSessionLive         = "session_live"
	ErrSessionStarting     = "session_starting"
	ErrSessionNotLive      = "session_not_live"
	ErrTerminalUnavailable = "terminal_unavailable"
	ErrStaleIncarnation    = "stale_incarnation"
	ErrInputLeaseHeld      = "input_lease_held"
	ErrProviderNotFound    = "provider_not_found"
	ErrProviderInvalid     = "provider_invalid"
	ErrProviderResolve     = "provider_resolve_failed"
	ErrHostCapacity        = "host_capacity"
	ErrLaunchFailed        = "launch_failed"
	ErrUnsupportedVersion  = "unsupported_version"
	ErrRateLimited         = "rate_limited"
	ErrStreamNotFound      = "stream_not_found"
	ErrStreamCanceled      = "stream_canceled"

	ErrPathNotFound           = "path_not_found"
	ErrNotDirectory           = "not_a_directory"
	ErrGitIdentityMissing     = "git_identity_missing"
	ErrGitInitFailed          = "git_init_failed"
	ErrGitCommitFailed        = "git_commit_failed"
	ErrGitAuthRequired        = "git_auth_required"
	ErrGitProxyFailed         = "git_proxy_failed"
	ErrGitNetworkFailed       = "git_network_failed"
	ErrCloneDestinationExists = "clone_destination_exists"
	ErrCloneInvalidName       = "clone_invalid_name"
	ErrCloneBusy              = "clone_busy"
	ErrCredentialExpired      = "credential_expired"
	ErrCredentialPersist      = "credential_persist_failed"
	ErrSSHUnavailable         = "ssh_unavailable"
	ErrSSHHostKeyUnknown      = "ssh_host_key_unknown"
	ErrSSHTrustFailed         = "ssh_trust_failed"
	ErrRepoNotReady           = "repo_not_ready"
	ErrRepoHasSessions        = "repo_has_sessions"
	ErrOperationNotFound      = "operation_not_found"
	ErrRepoNotFound           = "repo_not_found"
	ErrRepoExists             = "repo_exists"
	ErrRepoUnavailable        = "repo_unavailable"
	ErrRepoEmpty              = "repo_empty"
	ErrRepoBare               = "repo_bare"
	ErrRepoDetached           = "repo_detached"
	ErrRepoNotPrimary         = "repo_not_primary"
	ErrRepoNotGit             = "repo_not_git"
	ErrWorktreeNotFound       = "worktree_not_found"
	ErrWorktreePrimary        = "worktree_primary"
	ErrWorktreeHasSessions    = "worktree_has_sessions"
	ErrWorktreeNotReady       = "worktree_not_ready"
	ErrWorktreeLocked         = "worktree_locked"
	ErrWorktreeInconsistent   = "worktree_inconsistent"
	ErrWorktreeRemoveFailed   = "worktree_remove_failed"
	ErrBranchExists           = "branch_exists"
	ErrBranchNotFound         = "branch_not_found"
	ErrHarnessUnavailable     = "harness_unavailable"
	ErrTrustFailed            = "trust_failed"

	ErrInvalidCredentials     = "invalid_credentials"
	ErrAccountDisabled        = "account_disabled"
	ErrPasswordChangeRequired = "password_change_required"
	ErrCSRFInvalid            = "csrf_invalid"
	ErrSetupRequired          = "setup_required"
	ErrSetupComplete          = "setup_complete"
	ErrLastAdmin              = "last_admin"
	ErrUsernameTaken          = "username_taken"
	ErrInvalidPassword        = "invalid_password"
	ErrUserNotFound           = "user_not_found"

	ErrInternal = "internal"
	ErrProtocol = "protocol_error"
)

// Connection and queue errors.
var (
	ErrClosed       = errors.New("protocol: connection closed")
	ErrBackpressure = errors.New("protocol: send queue full")
)

// IsRPCError reports whether err is a protocol RPC error.
func IsRPCError(err error) bool {
	var target *RPCError
	return errors.As(err, &target)
}
