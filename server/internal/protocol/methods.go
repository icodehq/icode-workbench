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
	MethodSessionRead    = "session.read"
	MethodTerminalAttach = "terminal.attach"
	MethodTerminalLease  = "terminal.lease"
	MethodProviderProbe  = "provider.probe"
)

// API -> host repository/workspace methods.
const (
	MethodFSBrowse               = "fs.browse"
	MethodRepoList               = "repo.list"
	MethodRepoGet                = "repo.get"
	MethodRepoInspect            = "repo.inspect"
	MethodRepoInit               = "repo.init"
	MethodRepoClone              = "repo.clone"
	MethodRepoPreparationRetry   = "repo.preparationRetry"
	MethodRepoOperationStatus    = "repo.operationStatus"
	MethodRepoCredentialPersist  = "repo.credentialPersist"
	MethodSSHStatus              = "ssh.status"
	MethodSSHGenerate            = "ssh.generate"
	MethodSSHTest                = "ssh.test"
	MethodSSHTrust               = "ssh.trust"
	MethodRepoAdd                = "repo.add"
	MethodRepoUpdate             = "repo.update"
	MethodRepoRemove             = "repo.remove"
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
