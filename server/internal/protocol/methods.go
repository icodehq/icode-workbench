package protocol

// Host -> API request methods.
const (
	MethodHostHello       = "host.hello"
	MethodProviderResolve = "provider.resolve"
)

// Host -> API notification methods.
const (
	MethodHostHeartbeat = "host.heartbeat"
	MethodHostGoingAway = "host.goingAway"
	MethodStreamEvent   = "stream.event"
)

// API -> host request methods.
const (
	MethodSessionList    = "session.list"
	MethodSessionGet     = "session.get"
	MethodSessionCreate  = "session.create"
	MethodSessionStop    = "session.stop"
	MethodSessionResume  = "session.resume"
	MethodSessionRestart = "session.restart"
	MethodSessionRemove  = "session.remove"
	MethodTerminalAttach = "terminal.attach"
	MethodTerminalLease  = "terminal.lease"
	MethodProviderProbe  = "provider.probe"
)

// API -> host repository/workspace methods.
const (
	MethodRepoList               = "repo.list"
	MethodRepoGet                = "repo.get"
	MethodRepoAdd                = "repo.add"
	MethodRepoUpdate             = "repo.update"
	MethodWorktreeList           = "worktree.list"
	MethodWorktreeGet            = "worktree.get"
	MethodWorktreeAdd            = "worktree.add"
	MethodWorktreeRemove         = "worktree.remove"
	MethodWorktreePreviewRemoval = "worktree.removalPreview"
	MethodBranchList             = "branch.list"
	MethodHarnessList            = "harness.list"
	MethodHostOverview           = "host.overview"
	MethodHostSubscribe          = "host.subscribe"
	MethodSessionUpdate          = "session.update"
)

// API -> host notification methods.
const (
	MethodTerminalInput  = "terminal.input"
	MethodTerminalResize = "terminal.resize"
	MethodTerminalDetach = "terminal.detach"
	MethodStreamCancel   = "stream.cancel"
)
