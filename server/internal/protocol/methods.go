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
	MethodSessionList        = "session.list"
	MethodSessionGet         = "session.get"
	MethodSessionCreate      = "session.create"
	MethodSessionStop        = "session.stop"
	MethodSessionResume      = "session.resume"
	MethodSessionRestart     = "session.restart"
	MethodSessionRemove      = "session.remove"
	MethodSessionRead        = "session.read"
	MethodSessionAcknowledge = "session.acknowledge"
	MethodFileList           = "file.list"
	MethodFileRead           = "file.read"
	MethodFilePreview        = "file.preview"
	MethodFileRange          = "file.range"
	MethodFileWrite          = "file.write"
	MethodFileStat           = "file.stat"
	MethodFileCreate         = "file.create"
	MethodFileRename         = "file.rename"
	MethodFileMove           = "file.move"
	MethodFileCopy           = "file.copy"
	MethodFileCopyPaths      = "file.copyPaths"
	MethodFileRemove         = "file.remove"
	MethodFileTrash          = "file.trash"
	MethodFileRestore        = "file.restoreTrash"
	MethodFileListTrash      = "file.listTrash"
	MethodFileWatch          = "file.watch"
	MethodFileWatchRoots     = "file.watchRoots"
	MethodFileSearch         = "file.search"
	MethodFileCancelSearch   = "file.cancelSearch"
	MethodFileReplace        = "file.replace"
	MethodTerminalAttach     = "terminal.attach"
	MethodTerminalLease      = "terminal.lease"
	MethodProviderProbe      = "provider.probe"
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

// API -> host git methods.
const (
	MethodGitStatus         = "git.status"
	MethodGitCheckIgnore    = "git.checkIgnore"
	MethodGitDiff           = "git.diff"
	MethodGitFileAtRevision = "git.fileAtRevision"
	MethodGitApplyPatch     = "git.applyPatch"
	MethodGitBlame          = "git.blame"
	MethodGitLog            = "git.log"
	MethodGitCommitDetail   = "git.commitDetail"
	MethodGitRevisionDiff   = "git.revisionFileDiff"
	MethodGitStage          = "git.stage"
	MethodGitUnstage        = "git.unstage"
	MethodGitDiscardPaths   = "git.discardPaths"
	MethodGitResolve        = "git.resolveConflict"
	MethodGitCommit         = "git.commit"
	MethodGitAmend          = "git.amend"
	MethodGitRemotes        = "git.remotes"
	MethodGitFetch          = "git.fetch"
	MethodGitPull           = "git.pull"
	MethodGitPush           = "git.push"
	MethodGitPublish        = "git.publish"
	MethodGitPushTo         = "git.pushTo"
	MethodGitMerge          = "git.merge"
	MethodGitCherryPick     = "git.cherryPick"
	MethodGitRevert         = "git.revert"
	MethodGitReset          = "git.reset"
	MethodGitOperationState = "git.operationState"
	MethodGitContinue       = "git.continueOperation"
	MethodGitAbort          = "git.abortOperation"
)

// API -> host notification methods.
const (
	MethodTerminalInput  = "terminal.input"
	MethodTerminalResize = "terminal.resize"
	MethodTerminalDetach = "terminal.detach"
	MethodStreamCancel   = "stream.cancel"
)
