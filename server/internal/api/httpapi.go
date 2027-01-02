package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

const maxRequestBody = 6 << 20

const errPathBusy = "path_busy"

var errRequestBodyTooLarge = errors.New("request body is too large")

func (s *Server) routes() {
	s.mux.HandleFunc("GET /v1/health", s.handleHealth)
	s.mux.HandleFunc("GET /v1/meta", s.handleMeta)
	s.mux.HandleFunc("GET /v1/continuity", s.user(s.handleContinuity))
	s.mux.HandleFunc("POST /v1/continuity/summary-shown", s.user(s.handleContinuitySummaryShown))
	s.mux.HandleFunc("POST /v1/continuity/ack", s.user(s.handleContinuityAck))
	s.mux.HandleFunc("POST /v1/hosts/enroll", s.handleEnroll)
	s.mux.HandleFunc("GET /v1/host/connect", s.handleHostConnect)

	s.mux.HandleFunc("GET /v1/auth/status", s.handleAuthStatus)
	s.mux.HandleFunc("POST /v1/auth/setup", s.handleAuthSetup)
	s.mux.HandleFunc("POST /v1/auth/login", s.handleAuthLogin)
	s.mux.HandleFunc("POST /v1/auth/logout", s.handleAuthLogout)
	s.mux.HandleFunc("GET /v1/auth/me", s.webSession(s.handleAuthMe))
	s.mux.HandleFunc("PATCH /v1/auth/password", s.webSession(s.handleAuthPassword))

	s.mux.HandleFunc("GET /v1/hosts", s.user(s.handleHosts))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}", s.user(s.handleHost))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}", s.admin(s.handleHostPatch))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}", s.admin(s.handleHostRevoke))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/overview", s.user(s.handleOverview))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/upgrade", s.admin(s.handleHostUpgrade))
	s.mux.HandleFunc("GET /v1/enrollment-tokens", s.admin(s.handleEnrollmentTokens))
	s.mux.HandleFunc("GET /v1/mobile/status", s.admin(s.handleMobileStatus))
	s.mux.HandleFunc("POST /v1/mobile/enable", s.admin(s.handleMobileEnable))
	s.mux.HandleFunc("POST /v1/mobile/disable", s.admin(s.handleMobileDisable))
	s.mux.HandleFunc("POST /v1/mobile/pairing", s.admin(s.handleMobilePairing))
	s.mux.HandleFunc("GET /v1/mobile/devices", s.admin(s.handleMobileDevices))
	s.mux.HandleFunc("PATCH /v1/mobile/devices/{id}", s.admin(s.handleMobileDevicePatch))
	s.mux.HandleFunc("DELETE /v1/mobile/devices/{id}", s.admin(s.handleMobileDeviceRevoke))

	s.mux.HandleFunc("POST /v1/enrollment-tokens", s.admin(s.handleEnrollmentTokenCreate))
	s.mux.HandleFunc("DELETE /v1/enrollment-tokens/{id}", s.admin(s.handleEnrollmentTokenDelete))

	s.mux.HandleFunc("GET /v1/providers", s.user(s.handleProviders))
	s.mux.HandleFunc("POST /v1/providers", s.admin(s.handleProviderCreate))
	s.mux.HandleFunc("GET /v1/providers/{id}", s.user(s.handleProvider))
	s.mux.HandleFunc("PATCH /v1/providers/{id}", s.admin(s.handleProviderPatch))
	s.mux.HandleFunc("DELETE /v1/providers/{id}", s.admin(s.handleProviderDelete))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/providers/{providerId}/probe", s.admin(s.handleProviderProbe))

	s.mux.HandleFunc("POST /v1/hosts/{hostId}/fs/browse", s.user(s.handleFSBrowse))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos", s.user(s.handleRepos))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/inspect", s.user(s.handleRepoInspect))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/credentialPersist", s.user(s.handleRepoCredentialPersist))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/status", s.user(s.handleSSHStatus))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/generate", s.user(s.handleSSHGenerate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/test", s.user(s.handleSSHTest))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/ssh/trust", s.user(s.handleSSHTrust))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos", s.user(s.handleRepoCreate))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoGet))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoUpdate))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/repos/{repoId}", s.user(s.handleRepoRemove))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}/branches", s.user(s.handleBranches))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repos/{repoId}/worktrees", s.user(s.handleWorktrees))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/repos/{repoId}/worktrees", s.user(s.handleWorktreeCreate))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}", s.user(s.handleWorktreeGet))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/files", s.user(s.handleFileList))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file-index", s.user(s.handleFileIndex))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file", s.user(s.handleFileRead))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file/preview", s.user(s.handleFilePreview))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file/range", s.user(s.handleFileRange))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file/download", s.user(s.handleFileDownload))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file/media", s.user(s.handleFileMedia))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/file/html-preview-grant", s.user(s.handleHTMLPreviewGrantCreate))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/worktrees/{worktreeId}/file/html-preview-grant/{grantId}", s.user(s.handleHTMLPreviewGrantRevoke))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/file/html-preview-grant/{grantId}/requests", s.user(s.handleHTMLPreviewGrantRequests))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/file/html-preview-grant/{grantId}/directories", s.user(s.handleHTMLPreviewGrantAuthorize))
	s.mux.HandleFunc("GET /v1/html-preview/{grantId}/{path...}", s.handleHTMLPreviewFile)
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/write", s.user(s.handleFileWrite))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/stat", s.user(s.handleFileStat))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/uploads", s.user(s.handleFileUploadBegin))
	s.mux.HandleFunc("PUT /v1/hosts/{hostId}/worktrees/{worktreeId}/files/uploads/{uploadId}/chunks", s.user(s.handleFileUploadChunk))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/uploads/{uploadId}/complete", s.user(s.handleFileUploadComplete))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/worktrees/{worktreeId}/files/uploads/{uploadId}", s.user(s.handleFileUploadAbort))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/create", s.user(s.handleFileCreate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/rename", s.user(s.handleFileRename))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/move", s.user(s.handleFileMove))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/copy", s.user(s.handleFileCopy))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/copyPaths", s.user(s.handleFileCopyPaths))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/remove", s.user(s.handleFileRemove))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/trash", s.user(s.handleFileTrash))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/trash/restore", s.user(s.handleFileRestoreTrash))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/files/trash", s.user(s.handleFileTrashList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/search", s.user(s.handleFileSearch))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/search/cancel", s.user(s.handleFileSearchCancel))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/files/replace", s.user(s.handleFileReplace))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/status", s.user(s.handleGitStatus))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/checkIgnore", s.user(s.handleGitCheckIgnore))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/diff", s.user(s.handleGitDiff))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/fileAtRevision", s.user(s.handleGitFileAtRevision))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/applyPatch", s.user(s.handleGitApplyPatch))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/blame", s.user(s.handleGitBlame))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/log", s.user(s.handleGitLog))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/commitDetail", s.user(s.handleGitCommitDetail))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/revisionFileDiff", s.user(s.handleGitRevisionFileDiff))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/stage", s.user(s.handleGitStage))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/unstage", s.user(s.handleGitUnstage))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/discardPaths", s.user(s.handleGitDiscardPaths))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/resolveConflict", s.user(s.handleGitResolveConflict))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/commit", s.user(s.handleGitCommit))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/amend", s.user(s.handleGitAmend))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/remotes", s.user(s.handleGitRemotes))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/fetch", s.user(s.handleGitFetch))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/pull", s.user(s.handleGitPull))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/push", s.user(s.handleGitPush))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/publish", s.user(s.handleGitPublish))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/pushTo", s.user(s.handleGitPushTo))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/merge", s.user(s.handleGitMerge))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/cherryPick", s.user(s.handleGitCherryPick))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/revert", s.user(s.handleGitRevert))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/reset", s.user(s.handleGitReset))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/operationState", s.user(s.handleGitOperationState))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/continueOperation", s.user(s.handleGitContinueOperation))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/git/abortOperation", s.user(s.handleGitAbortOperation))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/removalPreview", s.user(s.handleWorktreePreview))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/worktrees/{worktreeId}", s.user(s.handleWorktreeRemove))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/review", s.user(s.handleReviewList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/review/threads", s.user(s.handleReviewCreateThread))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/worktrees/{worktreeId}/review/threads/{threadId}", s.user(s.handleReviewThreadPatch))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/worktrees/{worktreeId}/review/threads/{threadId}", s.user(s.handleReviewThreadDelete))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/review/threads/{threadId}/comments", s.user(s.handleReviewCommentAdd))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/worktrees/{worktreeId}/review/threads/{threadId}/comments/{commentId}", s.user(s.handleReviewCommentUpdate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/review/mark-sent", s.user(s.handleReviewMarkSent))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/review/views", s.user(s.handleReviewViewSet))
	s.mux.HandleFunc("GET /v1/workbench/layout", s.user(s.handleWorkbenchLayoutGet))
	s.mux.HandleFunc("POST /v1/workbench/layout/ops", s.user(s.handleWorkbenchLayoutOps))
	s.mux.HandleFunc("PUT /v1/workbench/layout", s.user(s.handleWorkbenchLayoutSeed))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/groups", s.user(s.handleHostGroupsList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/groups", s.user(s.handleGroupCreate))
	s.mux.HandleFunc("GET /v1/groups/events", s.handleGroupEventsWS)
	s.mux.HandleFunc("GET /v1/groups/{groupId}", s.user(s.handleGroupGet))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/transcript", s.user(s.handleGroupTranscript))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/turns/{turnId}/rows", s.user(s.handleGroupTurnRows))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/file-index", s.user(s.handleGroupFileIndex))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/items", s.user(s.handleGroupItems))
	s.mux.HandleFunc("PATCH /v1/groups/{groupId}", s.user(s.handleGroupPatch))
	s.mux.HandleFunc("DELETE /v1/groups/{groupId}", s.user(s.handleGroupDelete))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/stop", s.user(s.handleGroupStop))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/queue/resume", s.user(s.handleGroupQueueResume))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/posts", s.user(s.handleGroupPostCreate))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/attachments", s.user(s.handleGroupAttachmentUpload))
	s.mux.HandleFunc("DELETE /v1/groups/{groupId}/attachments/{attachmentId}", s.user(s.handleGroupAttachmentDelete))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/turns/{turnId}/retry", s.user(s.handleGroupTurnRetry))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/turns/{turnId}/steer", s.user(s.handleGroupTurnSteer))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/turns/{turnId}/send-now", s.user(s.handleGroupTurnSendNow))
	s.mux.HandleFunc("PATCH /v1/groups/{groupId}/turns/{turnId}/queue", s.user(s.handleGroupTurnQueueUpdate))
	s.mux.HandleFunc("DELETE /v1/groups/{groupId}/turns/{turnId}/queue", s.user(s.handleGroupTurnQueueDelete))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/members", s.user(s.handleGroupMemberAdd))
	s.mux.HandleFunc("DELETE /v1/groups/{groupId}/members/{memberId}", s.user(s.handleGroupMemberRemove))
	s.mux.HandleFunc("POST /v1/groups/{groupId}/requests/{requestId}/respond", s.user(s.handleGroupRequestRespond))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/files", s.user(s.handleGroupFileList))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/file", s.user(s.handleGroupFileRead))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/file/preview", s.user(s.handleGroupFilePreview))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/file/media", s.user(s.handleGroupFileMedia))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/members/{memberId}/files", s.user(s.handleGroupMemberFileList))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/members/{memberId}/file", s.user(s.handleGroupMemberFileRead))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/members/{memberId}/file/preview", s.user(s.handleGroupMemberFilePreview))
	s.mux.HandleFunc("GET /v1/groups/{groupId}/members/{memberId}/file/media", s.user(s.handleGroupMemberFileMedia))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots", s.user(s.handleBotsList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots", s.user(s.handleBotCreate))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}", s.user(s.handleBotGet))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/bots/{botId}", s.user(s.handleBotUpdate))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/bots/{botId}", s.user(s.handleBotDelete))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/chats", s.user(s.handleBotChats))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots/{botId}/chats/home", s.user(s.handleBotChatHome))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots/{botId}/chats/fresh", s.user(s.handleBotChatFresh))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/workers", s.user(s.handleBotWorkers))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots/{botId}/workers/{workerId}/stop", s.user(s.handleBotWorkerStop))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots/{botId}/workers/{workerId}/cleanup", s.user(s.handleBotWorkerCleanup))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/bots/{botId}/workers/{workerId}/respond", s.user(s.handleBotWorkerRespond))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/files", s.user(s.handleBotFileList))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/file", s.user(s.handleBotFileRead))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/file/preview", s.user(s.handleBotFilePreview))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/file/media", s.user(s.handleBotFileMedia))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/bots/{botId}/audit", s.user(s.handleBotAudit))
	s.mux.HandleFunc("GET /v1/bot/me", s.botCLI(s.handleBotCLIMe))
	s.mux.HandleFunc("GET /v1/bot/bots", s.botCLI(s.handleBotCLIBotsList))
	s.mux.HandleFunc("POST /v1/bot/bots", s.botCLI(s.handleBotCLIBotCreate))
	s.mux.HandleFunc("GET /v1/bot/bots/{botId}", s.botCLI(s.handleBotCLIBotShow))
	s.mux.HandleFunc("PATCH /v1/bot/bots/{botId}", s.botCLI(s.handleBotCLIBotUpdate))
	s.mux.HandleFunc("GET /v1/bot/bots/{botId}/chats", s.botCLI(s.handleBotCLIBotChats))
	s.mux.HandleFunc("GET /v1/bot/bots/{botId}/chats/{chatId}", s.botCLI(s.handleBotCLIBotChatRead))
	s.mux.HandleFunc("GET /v1/bot/groups", s.botCLI(s.handleBotCLIGroupsList))
	s.mux.HandleFunc("POST /v1/bot/groups", s.botCLI(s.handleBotCLIGroupCreate))
	s.mux.HandleFunc("GET /v1/bot/groups/{groupId}", s.botCLI(s.handleBotCLIGroupShow))
	s.mux.HandleFunc("PATCH /v1/bot/groups/{groupId}", s.botCLI(s.handleBotCLIGroupUpdate))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/members", s.botCLI(s.handleBotCLIGroupAddMember))
	s.mux.HandleFunc("DELETE /v1/bot/groups/{groupId}/members/{memberId}", s.botCLI(s.handleBotCLIGroupRemoveMember))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/posts", s.botCLI(s.handleBotCLIGroupPost))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/attachments", s.botCLI(s.handleBotCLIGroupAttachmentUpload))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/turns/{turnId}/retry", s.botCLI(s.handleBotCLIGroupTurnRetry))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/turns/{turnId}/steer", s.botCLI(s.handleBotCLIGroupTurnSteer))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/turns/{turnId}/send-now", s.botCLI(s.handleBotCLIGroupTurnSendNow))
	s.mux.HandleFunc("POST /v1/bot/groups/{groupId}/requests/{requestId}/respond", s.botCLI(s.handleBotCLIGroupRespond))
	s.mux.HandleFunc("GET /v1/bot/workbench/layout", s.botCLI(s.handleBotCLIWorkbenchLayoutShow))
	s.mux.HandleFunc("POST /v1/bot/workbench/layout/ops", s.botCLI(s.handleBotCLIWorkbenchLayoutOps))
	s.mux.HandleFunc("GET /v1/bot/repos", s.botCLI(s.handleBotCLIRepos))
	s.mux.HandleFunc("GET /v1/bot/workers", s.botCLI(s.handleBotCLIWorkersList))
	s.mux.HandleFunc("POST /v1/bot/workers", s.botCLI(s.handleBotCLIWorkerStart))
	s.mux.HandleFunc("GET /v1/bot/workers/{workerId}", s.botCLI(s.handleBotCLIWorkerGet))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/send", s.botCLI(s.handleBotCLIWorkerSend))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/stop", s.botCLI(s.handleBotCLIWorkerStop))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/cleanup", s.botCLI(s.handleBotCLIWorkerCleanup))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/answer", s.botCLI(s.handleBotCLIWorkerAnswer))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/approve", s.botCLI(s.handleBotCLIWorkerApprove))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/deny", s.botCLI(s.handleBotCLIWorkerDeny))
	s.mux.HandleFunc("POST /v1/bot/workers/{workerId}/defer", s.botCLI(s.handleBotCLIWorkerDefer))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/worktrees/{worktreeId}/sessions", s.user(s.handleSessionCreate))

	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions", s.user(s.handleSessions))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionGet))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionUpdate))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/read", s.user(s.handleSessionRead))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/acknowledge", s.user(s.handleSessionAcknowledge))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/stop", s.user(s.handleSessionStop))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/resume", s.user(s.handleSessionResume))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/restart", s.user(s.handleSessionRestart))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/prompt", s.user(s.handleSessionPrompt))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/terminal/prompt", s.user(s.handleSessionTerminalPrompt))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/queue", s.user(s.handleSessionQueueList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/queue", s.user(s.handleSessionQueue))
	s.mux.HandleFunc("PATCH /v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}", s.user(s.handleSessionQueuedUpdate))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}", s.user(s.handleSessionQueuedDelete))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}/steer", s.user(s.handleSessionSteerQueued))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/queue/{queueId}/send", s.user(s.handleSessionQueuedSend))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/queue/resume", s.user(s.handleSessionQueueResume))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/steer", s.user(s.handleSessionSteer))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/turns/{turnId}/cancel", s.user(s.handleSessionCancelTurn))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/permissions", s.user(s.handleSessionRespondPermission))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/questions", s.user(s.handleSessionRespondQuestion))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/chat/history", s.user(s.handleSessionChatHistory))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/chat/subagents/{agentId}/history", s.user(s.handleSessionChatSubagentHistory))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/background-tasks/stop", s.user(s.handleSessionStopBackgroundTask))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/handoff/terminal", s.user(s.handleSessionHandoffTerminal))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/commands", s.user(s.handleSessionCommands))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/attachments", s.user(s.handleSessionAttachmentsList))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/attachments", s.user(s.handleSessionAttachmentUpload))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/attachments/{attachmentId}/preview", s.user(s.handleSessionAttachmentPreview))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/sessions/{sessionId}/staged-files", s.user(s.handleSessionStageFile))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/sessions/{sessionId}/attachments/{attachmentId}", s.user(s.handleSessionAttachmentDelete))
	s.mux.HandleFunc("DELETE /v1/hosts/{hostId}/sessions/{sessionId}", s.user(s.handleSessionRemove))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/harnesses", s.user(s.handleHarnesses))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/storage", s.user(s.handleStorageInfo))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/storage/move", s.admin(s.handleStorageMove))
	s.mux.HandleFunc("POST /v1/hosts/{hostId}/storage/cleanup", s.admin(s.handleStorageCleanup))

	s.mux.HandleFunc("GET /v1/users", s.admin(s.handleUsers))
	s.mux.HandleFunc("POST /v1/users", s.admin(s.handleUserCreate))
	s.mux.HandleFunc("PATCH /v1/users/{id}", s.admin(s.handleUserPatch))
	s.mux.HandleFunc("POST /v1/users/{id}/reset-password", s.admin(s.handleUserResetPassword))

	s.mux.HandleFunc("POST /v1/ws-tickets", s.user(s.handleWSTicket))
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/events", s.handleEventsWS)
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/repo-operations/ws", s.handleRepoOperationsWS)
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/worktrees/{worktreeId}/files/watch", s.handleFilesWatchWS)
	s.mux.HandleFunc("GET /v1/hosts/{hostId}/sessions/{sessionId}/terminal", s.handleTerminalWS)
	s.mux.HandleFunc("/v1", s.handleAPINotFound)
	s.mux.HandleFunc("/v1/", s.handleAPINotFound)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": protocol.Version})
}

func (s *Server) handleMeta(w http.ResponseWriter, r *http.Request) {
	payload := map[string]any{
		"apiVersion":      s.opts.APIVersion,
		"protocolVersion": protocol.Version,
		"supportedHostProtocol": map[string]int{
			"min": protocol.MinSupportedVersion, "max": protocol.Version,
		},
		"apiCompatibility": map[string]string{
			"minClient": "0.101.0", "maxClient": s.opts.APIVersion,
		},
		"architectureMinVersion": s.opts.ArchitectureMinVersion,
		"capabilities": map[string]bool{
			"meta": true, "protocolNegotiation": true,
			"updatePolicy": true, "downgradeGuard": true,
			"continuity": s.opts.ContinuityFile != "", "runtimeManager": true,
		},
	}
	if state, ok := s.readUpdateState(); ok {
		payload["update"] = state
	}
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeAPIError(w, r, http.StatusNotFound, "not_found", "not found")
}

func (s *Server) handleEnroll(w http.ResponseWriter, r *http.Request) {
	var body struct {
		EnrollmentToken string `json:"enrollmentToken"`
		Name            string `json:"name"`
		Platform        string `json:"platform"`
		Arch            string `json:"arch"`
		Version         string `json:"version"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	host, token, err := s.hosts.Enroll(r.Context(), body.EnrollmentToken, body.Name, body.Platform, body.Arch, body.Version)
	if err != nil {
		status, code, message := mapAPIError(err)
		writeAPIError(w, r, status, code, message)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hostId": host.ID, "hostToken": token})
}

func (s *Server) handleHosts(w http.ResponseWriter, r *http.Request) {
	hosts, err := s.hosts.List(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (s *Server) handleHost(w http.ResponseWriter, r *http.Request) {
	host, err := s.hosts.Get(r.Context(), r.PathValue("hostId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"host": host})
}

func (s *Server) handleHostPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	host, err := s.hosts.UpdateName(r.Context(), r.PathValue("hostId"), body.Name)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"host": host})
}

func (s *Server) handleHostRevoke(w http.ResponseWriter, r *http.Request) {
	hostID := r.PathValue("hostId")
	if err := s.hosts.Revoke(r.Context(), hostID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.cleanupRevokedHost(hostID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleEnrollmentTokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.hosts.ListEnrollmentTokens(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

func (s *Server) handleEnrollmentTokenCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label string `json:"label"`
		TTL   int    `json:"ttlSeconds"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
			return
		}
	}
	ttl := time.Duration(body.TTL) * time.Second
	token, raw, err := s.hosts.CreateEnrollmentToken(r.Context(), body.Label, ttl)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id": token.ID, "label": token.Label, "expiresAt": token.ExpiresAt, "token": raw,
	})
}

func (s *Server) handleEnrollmentTokenDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.hosts.DeleteEnrollmentToken(r.Context(), r.PathValue("id")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type providerCreateRequest struct {
	Harness   provider.Harness `json:"harness"`
	Name      string           `json:"name"`
	BaseURL   string           `json:"baseUrl"`
	Model     string           `json:"model"`
	AuthStyle string           `json:"authStyle"`
	APIKey    string           `json:"apiKey"`
}

type providerPatchRequest struct {
	Harness   *provider.Harness `json:"harness"`
	Name      *string           `json:"name"`
	BaseURL   *string           `json:"baseUrl"`
	Model     *string           `json:"model"`
	AuthStyle *string           `json:"authStyle"`
	APIKey    *string           `json:"apiKey"`
}

func (s *Server) handleProviders(w http.ResponseWriter, r *http.Request) {
	providers, err := s.providers.List(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"providers": providers})
}

func (s *Server) handleProviderCreate(w http.ResponseWriter, r *http.Request) {
	var body providerCreateRequest
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	meta, err := s.providers.Create(r.Context(), ProviderInput{
		Harness: body.Harness, Name: body.Name, BaseURL: body.BaseURL,
		Model: body.Model, AuthStyle: body.AuthStyle, APIKey: body.APIKey,
	})
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProvider(w http.ResponseWriter, r *http.Request) {
	meta, err := s.providers.Metadata(r.Context(), r.PathValue("id"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProviderPatch(w http.ResponseWriter, r *http.Request) {
	var body providerPatchRequest
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	meta, err := s.providers.Update(r.Context(), r.PathValue("id"), ProviderPatch{
		Harness: body.Harness, Name: body.Name, BaseURL: body.BaseURL,
		Model: body.Model, AuthStyle: body.AuthStyle, APIKey: body.APIKey,
	})
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": meta})
}

func (s *Server) handleProviderDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.providers.Delete(r.Context(), r.PathValue("id")); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) hostConn(w http.ResponseWriter, r *http.Request) (*HostConn, bool) {
	conn, ok := s.hosts.Connection(r.PathValue("hostId"))
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return nil, false
	}
	return conn, true
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorkspaceOverview
	if err := s.callHost(r.Context(), conn, protocol.MethodHostOverview, nil, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepos(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.RepoListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoList, nil, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFSBrowse(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FsBrowseParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if len(params.Path) > 4096 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is too long")
		return
	}
	var result protocol.FsBrowseResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFSBrowse, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepoInspect(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoInspectParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if params.Path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	var result protocol.RepoInspection
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoInspect, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRepoCredentialPersist(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoCredentialPersistParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.RepoCredentialPersistResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoCredentialPersist,
		params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSSHStatus(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHStatus, 15*time.Second)
}

func (s *Server) handleSSHGenerate(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHGenerate, 30*time.Second)
}

func (s *Server) handleSSHTest(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHTest, 60*time.Second)
}

func (s *Server) handleSSHTrust(w http.ResponseWriter, r *http.Request) {
	s.sshCall(w, r, protocol.MethodSSHTrust, 30*time.Second)
}

func (s *Server) sshCall(w http.ResponseWriter, r *http.Request, method string, timeout time.Duration) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params map[string]any
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result json.RawMessage
	if err := s.callHost(r.Context(), conn, method, params, &result, timeout); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if len(result) == 0 {
		result = json.RawMessage("{}")
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(result)
}

func (s *Server) handleRepoCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.RepoAddParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.RepoSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoAdd, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleRepoGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.RepoSnapshot
	params := protocol.RepoIDParams{RepoID: r.PathValue("repoId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoGet, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleRepoRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.RepoIDParams{RepoID: r.PathValue("repoId")}
	var result protocol.RepoRemoveResult
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoRemove, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

const (
	hostCapabilityProtocolRange     = "protocolRange"
	hostCapabilityRepoDefaultBranch = "repoDefaultBranch"
)

func (s *Server) handleRepoUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Name          *string `json:"name"`
		DefaultBranch *string `json:"defaultBranch"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if body.Name == nil && body.DefaultBranch == nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
			"name or defaultBranch is required")
		return
	}
	// Range-capable agents advertise their capability map. Reject a default
	// branch update before calling an old host so a combined name+branch
	// request cannot partially apply. Hosts without a capability map fall
	// through to the response check below.
	if body.DefaultBranch != nil {
		if _, rangeCapable := conn.Capability(hostCapabilityProtocolRange); rangeCapable {
			if supported, _ := conn.Capability(hostCapabilityRepoDefaultBranch); !supported {
				writeAPIError(w, r, http.StatusBadGateway, protocol.ErrHostUnsupported,
					"host does not support updating the default branch (upgrade the host)")
				return
			}
		}
	}
	var result protocol.RepoSnapshot
	params := protocol.RepoUpdateParams{
		RepoID: r.PathValue("repoId"), Name: body.Name, DefaultBranch: body.DefaultBranch,
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodRepoUpdate, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if body.DefaultBranch != nil {
		expected := strings.TrimSpace(*body.DefaultBranch)
		if result.DefaultBranch != expected {
			writeAPIError(w, r, http.StatusBadGateway, protocol.ErrHostUnsupported,
				"host did not apply the default branch change (upgrade the host)")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"repo": result})
}

func (s *Server) handleBranches(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	includeRemotes, _ := strconv.ParseBool(r.URL.Query().Get("includeRemotes"))
	params := protocol.BranchListParams{RepoID: r.PathValue("repoId"), IncludeRemotes: includeRemotes}
	var result protocol.BranchListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBranchList, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktrees(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.WorktreeListParams{RepoID: r.PathValue("repoId")}
	var result protocol.WorktreeListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktreeCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Branch  string `json:"branch"`
		BaseRef string `json:"baseRef"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(r, &body); err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
			return
		}
	}
	params := protocol.WorktreeAddParams{
		RepoID: r.PathValue("repoId"), Branch: body.Branch, BaseRef: body.BaseRef,
	}
	var result protocol.WorktreeSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeAdd, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worktree": result})
}

func (s *Server) handleWorktreeGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorktreeSnapshot
	params := protocol.WorktreeIDParams{WorktreeID: r.PathValue("worktreeId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeGet, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"worktree": result})
}

func (s *Server) handleFileList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	params := protocol.FileListParams{
		WorktreeID: r.PathValue("worktreeId"),
		Path:       query.Get("path"),
	}
	for name, target := range map[string]*bool{
		"hideIgnored":  &params.HideIgnored,
		"hideDotfiles": &params.HideDotfiles,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	params.Revision = query.Get("revision")
	switch sort := query.Get("sort"); sort {
	case "", "name", "type", "modified":
		params.Sort = sort
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid sort")
		return
	}
	switch direction := query.Get("direction"); direction {
	case "", "asc", "desc":
		params.Direction = direction
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid direction")
		return
	}
	for name, target := range map[string]*int{
		"offset": &params.Offset,
		"limit":  &params.Limit,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	var result protocol.FileListing
	if err := s.callHost(r.Context(), conn, protocol.MethodFileList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileIndex(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	params := protocol.FileIndexParams{
		WorktreeID: r.PathValue("worktreeId"),
		Query:      query.Get("q"),
		Scope:      query.Get("scope"),
	}
	for name, target := range map[string]*bool{
		"hideIgnored":  &params.HideIgnored,
		"hideDotfiles": &params.HideDotfiles,
		"force":        &params.Force,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	if raw := query.Get("limit"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid limit")
			return
		}
		params.Limit = limit
	}
	var result protocol.FileIndexResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileIndex, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileRead(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FileReadParams{
		WorktreeID: r.PathValue("worktreeId"),
		Path:       r.URL.Query().Get("path"),
	}
	var result protocol.FileContent
	if err := s.callHost(r.Context(), conn, protocol.MethodFileRead, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFilePreview(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	kind := imagex.KindForPath(path)
	if !imagex.IsRaster(kind) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported image type")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FilePreviewParams{
		WorktreeID: r.PathValue("worktreeId"),
		Path:       path,
	}
	var result protocol.FilePreviewResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFilePreview, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	data, err := protocol.DecodeBase64(result.DataB64, int(imagex.MaxPreviewBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid image preview")
		return
	}
	w.Header().Set("Content-Type", imagex.MIME(kind))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if result.ETag != "" {
		w.Header().Set("ETag", strconv.Quote(result.ETag))
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

// previewRangeExtensions are the formats the range endpoint may serve. Hosts
// keep the range primitive generic; this HTTP allowlist is the media policy.
var previewRangeExtensions = map[string]struct{}{
	".pdf":  {},
	".docx": {},
	".xlsx": {},
	".xlsm": {},
	".xlsb": {},
	".xls":  {},
	".ods":  {},
	".pptx": {},
	".pptm": {},
	".ppsx": {},
	".ppsm": {},
	".potx": {},
	".potm": {},
}

// isPreviewRangePath reports whether path has an extension the range endpoint
// serves, using the basename and case-insensitive comparison.
func isPreviewRangePath(value string) bool {
	base := value
	if slash := strings.LastIndexAny(base, `/\`); slash >= 0 {
		base = base[slash+1:]
	}
	dot := strings.LastIndexByte(base, '.')
	if dot <= 0 || dot == len(base)-1 {
		return false
	}
	_, ok := previewRangeExtensions[strings.ToLower(base[dot:])]
	return ok
}

func (s *Server) handleFileRange(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	if !isPreviewRangePath(path) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported preview type")
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "offset must be a non-negative integer")
		return
	}
	length, err := strconv.ParseInt(r.URL.Query().Get("length"), 10, 64)
	if err != nil || length <= 0 || length > protocol.MaxFileRangeBytes {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid range length")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FileRangeParams{
		WorktreeID: r.PathValue("worktreeId"),
		Path:       path,
		Offset:     offset,
		Length:     length,
	}
	var result protocol.FileRangeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileRange, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if len(result.DataB64) > base64.StdEncoding.EncodedLen(int(protocol.MaxFileRangeBytes)) {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid file range")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	writeJSON(w, http.StatusOK, result)
}

// downloadFileName keeps the final path component and drops control characters.
func downloadFileName(value string) string {
	base := value
	if slash := strings.LastIndexAny(base, `/\`); slash >= 0 {
		base = base[slash+1:]
	}
	base = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, base)
	if base == "" || base == "." || base == ".." {
		return "download"
	}
	return base
}

func (s *Server) fetchDownloadChunk(
	ctx context.Context,
	conn *HostConn,
	worktreeID, path string,
	offset, length, size int64,
	etag string,
) ([]byte, error) {
	var result protocol.FileRangeResult
	params := protocol.FileRangeParams{
		WorktreeID: worktreeID,
		Path:       path,
		Offset:     offset,
		Length:     length,
	}
	if err := s.callHost(ctx, conn, protocol.MethodFileRange, params, &result, 20*time.Second); err != nil {
		return nil, err
	}
	return validateHostRange(result, offset, length, size, etag)
}

// handleFileDownload streams one file as an attachment. The API fetches
// bounded range chunks from the host, so large files never sit in memory here.
func (s *Server) handleFileDownload(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" || strings.ContainsAny(path, "\x00\r\n") {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	worktreeID := r.PathValue("worktreeId")
	var stat protocol.FileStatResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileStat, protocol.FileStatParams{
		WorktreeID: worktreeID,
		Path:       path,
	}, &stat, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if stat.Kind != "file" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrNotAFile, "not a file")
		return
	}
	if stat.Size < 0 || stat.Size > protocol.MaxFileDownloadBytes {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrFileTooLarge, "file is too large to download")
		return
	}

	var first []byte
	if r.Method != http.MethodHead && stat.Size > 0 {
		length := min(protocol.MaxFileRangeBytes, stat.Size)
		data, err := s.fetchDownloadChunk(r.Context(), conn, worktreeID, path, 0, length, stat.Size, stat.ETag)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		first = data
	}

	name := downloadFileName(path)
	disposition := mime.FormatMediaType("attachment", map[string]string{"filename": name})
	if disposition == "" {
		disposition = "attachment"
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", disposition)
	w.Header().Set("Content-Length", strconv.FormatInt(stat.Size, 10))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if r.Method == http.MethodHead || stat.Size == 0 {
		w.WriteHeader(http.StatusOK)
		return
	}

	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	writeChunk := func(data []byte) bool {
		if _, err := w.Write(data); err != nil {
			return false
		}
		if flusher != nil {
			flusher.Flush()
		}
		return true
	}
	if !writeChunk(first) {
		return
	}
	offset := int64(len(first))
	for offset < stat.Size {
		length := min(protocol.MaxFileRangeBytes, stat.Size-offset)
		data, err := s.fetchDownloadChunk(r.Context(), conn, worktreeID, path, offset, length, stat.Size, stat.ETag)
		if err != nil {
			// Headers are already sent; abort the connection instead of
			// appending an error body to a partial file.
			panic(http.ErrAbortHandler)
		}
		if !writeChunk(data) {
			return
		}
		offset += int64(len(data))
	}
}

func (s *Server) decodeFileRequest(w http.ResponseWriter, r *http.Request, value any) bool {
	if err := decodeJSON(r, value); err != nil {
		status := http.StatusBadRequest
		code := protocol.ErrInvalidRequest
		if errors.Is(err, errRequestBodyTooLarge) {
			status = http.StatusRequestEntityTooLarge
			code = protocol.ErrFileTooLarge
		}
		writeAPIError(w, r, status, code, err.Error())
		return false
	}
	return true
}

func (s *Server) handleFileWrite(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileWriteParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.Path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	var result protocol.FileWriteResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileWrite, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileStat(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileStatParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.Path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	var result protocol.FileStatResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileStat, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileUploadBegin(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Directory string `json:"directory"`
		Name      string `json:"name"`
		Size      int64  `json:"size"`
	}
	if !s.decodeFileRequest(w, r, &body) {
		return
	}
	if body.Name == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "name is required")
		return
	}
	if body.Size < 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "size must not be negative")
		return
	}
	if body.Size > protocol.MaxFileUploadBytes {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrFileTooLarge, "file is too large")
		return
	}
	params := protocol.FileUploadBeginParams{
		WorktreeID: r.PathValue("worktreeId"),
		Directory:  body.Directory,
		Name:       body.Name,
		Size:       body.Size,
	}
	var result protocol.FileUploadBeginResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileUploadBegin, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileUploadChunk(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	rawOffset := r.URL.Query().Get("offset")
	offset, err := strconv.ParseInt(rawOffset, 10, 64)
	if rawOffset == "" || err != nil || offset < 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "offset must be a non-negative integer")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, protocol.MaxUploadChunkBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrFileTooLarge, "upload chunk is too large")
		return
	}
	if len(body) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "upload chunk is empty")
		return
	}
	params := protocol.FileUploadChunkParams{
		WorktreeID: r.PathValue("worktreeId"),
		UploadID:   r.PathValue("uploadId"),
		Offset:     offset,
		Data:       protocol.EncodeBase64(body),
	}
	var result protocol.FileUploadChunkResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileUploadChunk, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileUploadComplete(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FileUploadCompleteParams{
		WorktreeID: r.PathValue("worktreeId"),
		UploadID:   r.PathValue("uploadId"),
	}
	if params.UploadID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "uploadId is required")
		return
	}
	var result protocol.FileUploadCompleteResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileUploadComplete, params, &result, 10*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileUploadAbort(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FileUploadAbortParams{
		WorktreeID: r.PathValue("worktreeId"),
		UploadID:   r.PathValue("uploadId"),
	}
	if params.UploadID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "uploadId is required")
		return
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodFileUploadAbort, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFileCreate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileCreateParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.Path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	var result protocol.FileCreateResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileCreate, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileRename(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileRenameParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.From == "" || params.To == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "from and to are required")
		return
	}
	var result protocol.FileRenameResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileRename, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileTransfer(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FilePairsParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if len(params.Items) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "items are required")
		return
	}
	var result protocol.FileBatchResult
	if err := s.callHost(r.Context(), conn, method, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileMove(w http.ResponseWriter, r *http.Request) {
	s.handleFileTransfer(w, r, protocol.MethodFileMove)
}

func (s *Server) handleFileCopy(w http.ResponseWriter, r *http.Request) {
	s.handleFileTransfer(w, r, protocol.MethodFileCopy)
}

func (s *Server) handleFileCopyPaths(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileCopyPathsParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if len(params.Paths) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "paths are required")
		return
	}
	var result protocol.FileCopyPathsResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileCopyPaths, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileSearch(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileSearchParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.SearchID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "searchId is required")
		return
	}
	var result protocol.FileSearchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileSearch, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileSearchCancel(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileSearchCancelParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.SearchID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "searchId is required")
		return
	}
	var result protocol.FileSearchCancelResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileCancelSearch, params, &result, 10*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileReplace(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileReplaceParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.FileReplaceResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileReplace, params, &result, 120*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileRemoveParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if len(params.Paths) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "paths are required")
		return
	}
	var result protocol.FileBatchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileRemove, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileTrash(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileTrashParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if len(params.Paths) == 0 {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "paths are required")
		return
	}
	var result protocol.FileTrashResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileTrash, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileRestoreTrash(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.FileRestoreTrashParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.OperationID == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "operationId is required")
		return
	}
	var result protocol.FileRestoreTrashResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileRestore, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleFileTrashList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.FileStatParams{WorktreeID: r.PathValue("worktreeId")}
	var result protocol.FileTrashListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileListTrash, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitStatus(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitStatusParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitStatusResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitStatus, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitCheckIgnore(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitCheckIgnoreParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitCheckIgnoreResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitCheckIgnore, params, &result, 10*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitDiff(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitDiffParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitDiffResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitDiff, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitFileAtRevision(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitFileAtRevisionParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitFileAtRevisionResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitFileAtRevision, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitApplyPatch(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitApplyPatchParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitApplyPatchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitApplyPatch, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitBlame(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitBlameParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitBlameResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitBlame, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitLog(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitLogParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitLogResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitLog, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitCommitDetail(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitCommitDetailParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitCommitDetailResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitCommitDetail, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitRevisionFileDiff(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitRevisionDiffParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitDiffResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitRevisionDiff, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitStage(w http.ResponseWriter, r *http.Request) {
	s.handleGitPaths(w, r, protocol.MethodGitStage)
}

func (s *Server) handleGitUnstage(w http.ResponseWriter, r *http.Request) {
	s.handleGitPaths(w, r, protocol.MethodGitUnstage)
}

func (s *Server) handleGitPaths(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitPathsParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitBatchResult
	if err := s.callHost(r.Context(), conn, method, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitDiscardPaths(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitDiscardParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitBatchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitDiscardPaths, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitResolveConflict(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitResolveConflictParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result struct{}
	if err := s.callHost(r.Context(), conn, protocol.MethodGitResolve, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, struct{}{})
}

func (s *Server) handleGitCommit(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitCommitParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitCommitResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitCommit, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitAmend(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitAmendParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitCommitResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitAmend, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitRemotes(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitOperationParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitRemotesResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitRemotes, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitFetch(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitFetchParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result struct{}
	if err := s.callHost(r.Context(), conn, protocol.MethodGitFetch, params, &result, 3*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, struct{}{})
}

func (s *Server) handleGitPull(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitPullParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitUpstreamResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitPull, params, &result, 3*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitPush(w http.ResponseWriter, r *http.Request) {
	s.handleGitPushOperation(w, r, protocol.MethodGitPush)
}

func (s *Server) handleGitPublish(w http.ResponseWriter, r *http.Request) {
	s.handleGitPushOperation(w, r, protocol.MethodGitPublish)
}

func (s *Server) handleGitPushOperation(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitPushParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitUpstreamResult
	if err := s.callHost(r.Context(), conn, method, params, &result, 3*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitPushTo(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitPushToParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitUpstreamResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitPushTo, params, &result, 3*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitMerge(w http.ResponseWriter, r *http.Request) {
	s.handleGitIntegration(w, r, protocol.MethodGitMerge)
}

func (s *Server) handleGitCherryPick(w http.ResponseWriter, r *http.Request) {
	s.handleGitPick(w, r, protocol.MethodGitCherryPick)
}

func (s *Server) handleGitRevert(w http.ResponseWriter, r *http.Request) {
	s.handleGitPick(w, r, protocol.MethodGitRevert)
}

func (s *Server) handleGitIntegration(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitMergeParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitIntegrationResult
	if err := s.callHost(r.Context(), conn, method, params, &result, 2*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitPick(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitPickParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitIntegrationResult
	if err := s.callHost(r.Context(), conn, method, params, &result, 2*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitReset(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitResetParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitResetResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitReset, params, &result, 2*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitOperationState(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitOperationParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitOperationStatusResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitOperationState, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitContinueOperation(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitOperationParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitIntegrationResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitContinue, params, &result, 2*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGitAbortOperation(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var params protocol.GitOperationParams
	if !s.decodeFileRequest(w, r, &params) {
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	var result protocol.GitAbortResult
	if err := s.callHost(r.Context(), conn, protocol.MethodGitAbort, params, &result, 2*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktreePreview(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.WorktreeRemovalPreview
	params := protocol.WorktreeIDParams{WorktreeID: r.PathValue("worktreeId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreePreviewRemoval, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWorktreeRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	deleteBranch, _ := strconv.ParseBool(r.URL.Query().Get("deleteBranch"))
	removeSessions, _ := strconv.ParseBool(r.URL.Query().Get("removeSessions"))
	params := protocol.WorktreeRemoveParams{
		WorktreeID: r.PathValue("worktreeId"), DeleteBranch: deleteBranch,
		RemoveSessions: removeSessions,
	}
	var result protocol.RemoveWorktreeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodWorktreeRemove, params, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": result})
}

func (s *Server) handleSessions(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionListParams{WorktreeID: r.URL.Query().Get("worktreeId")}
	var result protocol.SessionListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionCreate(w http.ResponseWriter, r *http.Request) {
	var params protocol.SessionCreateParams
	if err := decodeJSON(r, &params); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params.WorktreeID = r.PathValue("worktreeId")
	if params.Kind == "" {
		params.Kind = "terminal"
	}
	if params.Kind != "terminal" && params.Kind != "chat" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "unknown session kind")
		return
	}
	if params.Cwd != "" && (params.Kind != "terminal" || params.Harness != "shell") {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "cwd is only supported for shell terminals")
		return
	}
	if params.Kind == "chat" {
		if params.PermissionMode == "" {
			params.PermissionMode = "full-access"
		}
		params.ApprovalMode = ""
	} else {
		params.PermissionMode = ""
		params.ApprovalMode = approval.Normalize(params.ApprovalMode)
		if !approval.Valid(params.ApprovalMode) {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "unknown approval mode")
			return
		}
		if params.ApprovalMode == approval.ModeUnattended {
			identity, ok := identityFrom(r.Context())
			if !ok || identity.User.Role != "admin" {
				writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
					"admin role required to start a session without prompts")
				return
			}
			if !approval.Supports(params.Harness) {
				writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest,
					"this harness does not support starting without prompts")
				return
			}
		}
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	// The provider is optional: an empty ID starts the session on the host's
	// own CLI configuration.
	if params.ProviderID != "" {
		cfg, err := s.providers.Get(r.Context(), params.ProviderID)
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if string(cfg.Harness) != params.Harness {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrProviderInvalid, "provider harness does not match the session harness")
			return
		}
		conn.Grant(params.ProviderID)
	}
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionCreate, params, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionGet(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var snapshot protocol.SessionSnapshot
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionGet, params, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) handleSessionUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Title          string  `json:"title"`
		PermissionMode *string `json:"permissionMode"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionUpdateParams{
		SessionID: r.PathValue("sessionId"), Title: body.Title, PermissionMode: body.PermissionMode,
	}
	var snapshot protocol.SessionSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionUpdate, params, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) handleSessionPrompt(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Text        string   `json:"text"`
		Attachments []string `json:"attachments"`
		Delivery    string   `json:"delivery"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionPromptParams{
		SessionID: r.PathValue("sessionId"),
		Input:     protocol.ChatPromptInput{Text: body.Text, Attachments: body.Attachments, Delivery: body.Delivery},
	}
	var result protocol.SessionPromptResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionPrompt, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionQueueList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionQueueListParams{SessionID: r.PathValue("sessionId")}
	var result protocol.SessionQueueListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueueList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionQueue(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Text        string   `json:"text"`
		Attachments []string `json:"attachments"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	author := ""
	if identity, ok := identityFrom(r.Context()); ok {
		author = identity.User.Username
	}
	params := protocol.SessionQueueParams{
		SessionID: r.PathValue("sessionId"), Text: body.Text, Attachments: body.Attachments, Author: author,
	}
	var result protocol.SessionQueueResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueue, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionQueuedUpdate(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Text string `json:"text"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionQueuedUpdateParams{
		SessionID: r.PathValue("sessionId"), QueueID: r.PathValue("queueId"), Text: body.Text,
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueuedUpdate, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionQueuedDelete(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionQueuedDeleteParams{
		SessionID: r.PathValue("sessionId"), QueueID: r.PathValue("queueId"),
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueuedDelete, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionSteer(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		Text string `json:"text"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionSteerParams{SessionID: r.PathValue("sessionId"), Text: body.Text}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionSteer, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionSteerQueued(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionSteerQueuedParams{
		SessionID: r.PathValue("sessionId"), QueueID: r.PathValue("queueId"),
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionSteerQueued, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionQueuedSend(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionQueuedSendParams{
		SessionID: r.PathValue("sessionId"), QueueID: r.PathValue("queueId"),
	}
	var result protocol.SessionPromptResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueuedSend, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionQueueResume(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionQueuedResumeParams{SessionID: r.PathValue("sessionId")}
	var result protocol.SessionQueuedResumeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionQueueResume, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionHandoffTerminal(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionHandoffTerminalParams{SessionID: r.PathValue("sessionId")}
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionHandoffTerminal, params, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionCommands(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionCommandsParams{SessionID: r.PathValue("sessionId")}
	var result protocol.SessionCommandsResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionCommands, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionAttachmentsList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionAttachmentsListParams{SessionID: r.PathValue("sessionId")}
	var result protocol.SessionAttachmentsListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionAttachments, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionAttachmentUpload(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, protocol.MaxChatAttachmentBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrInvalidRequest, "attachment is too large")
		return
	}
	name := r.URL.Query().Get("name")
	if name == "" {
		name = "attachment"
	}
	params := protocol.SessionAttachmentUploadParams{
		SessionID: r.PathValue("sessionId"), Name: name,
		Mime: r.Header.Get("Content-Type"), Data: protocol.EncodeBase64(body),
	}
	var result protocol.SessionAttachmentUploadResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionUploadAttachment, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionAttachmentPreview(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionAttachmentPreviewParams{
		SessionID: r.PathValue("sessionId"), AttachmentID: r.PathValue("attachmentId"),
	}
	var result protocol.SessionAttachmentPreviewResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionAttachmentPreview, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	data, err := protocol.DecodeBase64(result.DataB64, protocol.MaxChatAttachmentBytes)
	if err != nil {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid attachment preview")
		return
	}
	w.Header().Set("Content-Type", result.Mime)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleSessionStageFile(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, protocol.MaxChatStagedFileBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrInvalidRequest, "file is too large")
		return
	}
	name := r.URL.Query().Get("name")
	if name == "" {
		name = "file"
	}
	params := protocol.SessionStageFileParams{
		SessionID: r.PathValue("sessionId"), Name: name, Data: protocol.EncodeBase64(body),
	}
	var result protocol.SessionStageFileResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionStageFile, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionAttachmentDelete(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionAttachmentDeleteParams{
		SessionID: r.PathValue("sessionId"), AttachmentID: r.PathValue("attachmentId"),
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionDeleteAttachment, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionCancelTurn(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionCancelTurnParams{
		SessionID: r.PathValue("sessionId"),
		TurnID:    r.PathValue("turnId"),
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionCancelTurn, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionRespondPermission(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		RequestID string `json:"requestId"`
		Decision  string `json:"decision"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionRespondPermissionParams{
		SessionID: r.PathValue("sessionId"),
		RequestID: body.RequestID,
		Decision:  body.Decision,
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRespondPermission, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionRespondQuestion(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		RequestID string   `json:"requestId"`
		Answers   []string `json:"answers"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionRespondQuestionParams{
		SessionID: r.PathValue("sessionId"),
		RequestID: body.RequestID,
		Answers:   body.Answers,
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRespondQuestion, params, nil, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionChatHistory(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	params := protocol.SessionChatHistoryParams{
		SessionID:     r.PathValue("sessionId"),
		BeforeOrdinal: before,
		Limit:         limit,
	}
	var result protocol.SessionChatHistoryResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionChatHistory, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionChatSubagentHistory(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	params := protocol.SessionChatSubagentHistoryParams{
		SessionID:     r.PathValue("sessionId"),
		AgentID:       r.PathValue("agentId"),
		BeforeOrdinal: before,
		Limit:         limit,
	}
	var result protocol.SessionChatSubagentHistoryResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionChatSubagentHistory, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionStopBackgroundTask(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body struct {
		TaskID string `json:"taskId"`
	}
	if err := decodeJSON(r, &body); err != nil && err.Error() != "EOF" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	params := protocol.SessionStopBackgroundTaskParams{
		SessionID: r.PathValue("sessionId"),
		TaskID:    body.TaskID,
	}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionStopBackgroundTask, params, nil, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSessionRead(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.SessionReadResult
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRead, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": result.Cleared})
}

func (s *Server) handleSessionAcknowledge(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var snapshot protocol.SessionSnapshot
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionAcknowledge, params, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) handleSessionStop(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var snapshot protocol.SessionSnapshot
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionStop, params, &snapshot, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": snapshot})
}

func (s *Server) relaunch(w http.ResponseWriter, r *http.Request, method string) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	sessionID := r.PathValue("sessionId")
	var snapshot protocol.SessionSnapshot
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionGet,
		protocol.SessionIDParams{SessionID: sessionID}, &snapshot, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	if snapshot.ApprovalMode == approval.ModeUnattended {
		identity, ok := identityFrom(r.Context())
		if !ok || identity.User.Role != "admin" {
			writeAPIError(w, r, http.StatusForbidden, protocol.ErrForbidden,
				"admin role required to restart or resume a session without prompts")
			return
		}
	}
	if snapshot.ProviderID != "" {
		if _, err := s.providers.Metadata(r.Context(), snapshot.ProviderID); err != nil {
			writeAPIError(w, r, http.StatusConflict, protocol.ErrProviderResolve,
				"The provider this session used is no longer available. Re-add it in Settings → Providers.")
			return
		}
		conn.Grant(snapshot.ProviderID)
	}
	var result protocol.SessionLaunchResult
	if err := s.callHost(r.Context(), conn, method, protocol.SessionIDParams{SessionID: sessionID}, &result, 180*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleSessionResume(w http.ResponseWriter, r *http.Request) {
	s.relaunch(w, r, protocol.MethodSessionResume)
}

func (s *Server) handleSessionRestart(w http.ResponseWriter, r *http.Request) {
	s.relaunch(w, r, protocol.MethodSessionRestart)
}

func (s *Server) handleSessionRemove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.SessionIDParams{SessionID: r.PathValue("sessionId")}
	var result protocol.RemoveSessionResult
	if err := s.callHost(r.Context(), conn, protocol.MethodSessionRemove, params, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": result})
}

func (s *Server) handleHarnesses(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.HarnessListResult
	if err := s.callHost(r.Context(), conn, protocol.MethodHarnessList, nil, &result, 30*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleStorageInfo(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.StorageInfoResult
	if err := s.callHost(r.Context(), conn, protocol.MethodStorageInfo, nil, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleStorageMove(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var body protocol.StorageMoveParams
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	var result protocol.StorageMoveResult
	if err := s.callHost(r.Context(), conn, protocol.MethodStorageMove, body, &result, 60*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleStorageCleanup(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.StorageCleanupResult
	if err := s.callHost(r.Context(), conn, protocol.MethodStorageCleanup, nil, &result, 10*time.Minute); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleProviderProbe(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	providerID := r.PathValue("providerId")
	if _, err := s.providers.Metadata(r.Context(), providerID); err != nil {
		writeMappedError(w, r, err)
		return
	}
	conn.Grant(providerID)
	var result protocol.ProviderProbeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodProviderProbe,
		protocol.ProviderProbeParams{ProviderID: providerID}, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleWSTicket(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Purpose    string `json:"purpose"`
		HostID     string `json:"hostId"`
		SessionID  string `json:"sessionId"`
		WorktreeID string `json:"worktreeId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if body.Purpose == "group-events" {
		body.HostID = ""
	} else if !s.hosts.IsOnline(body.HostID) {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	token, expires, err := s.tickets.Issue(body.Purpose, body.HostID, body.SessionID, body.WorktreeID)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ticket": token, "expiresAt": expires})
}

func (s *Server) callHost(ctx context.Context, conn *HostConn, method string, params, result any, timeout time.Duration) error {
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return conn.Call(callCtx, method, params, result)
}

var errRequestBodyEmpty = errors.New("request body is empty")

func decodeJSON(r *http.Request, value any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBody+1))
	if err != nil {
		return err
	}
	if len(data) > maxRequestBody {
		return fmt.Errorf("%w: exceeds %d bytes", errRequestBodyTooLarge, maxRequestBody)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return errRequestBodyEmpty
	}
	if err := json.Unmarshal(data, value); err != nil {
		return fmt.Errorf("invalid JSON: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeMappedError(w http.ResponseWriter, r *http.Request, err error) {
	status, code, message, details := mapAPIErrorDetails(err)
	writeAPIErrorDetails(w, r, status, code, message, details)
}

func writeAPIError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	writeAPIErrorDetails(w, r, status, code, message, nil)
}

type requestLogKey struct{}

// requestLogInfo carries the request-scoped request id and logger from the
// middleware down to error writers and services handling the request.
type requestLogInfo struct {
	logger    *slog.Logger
	requestID string

	mu     sync.Mutex
	hostID string
}

func (s *Server) requestLogMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		info := &requestLogInfo{logger: s.logger, requestID: randomHex(8)}
		ctx := context.WithValue(r.Context(), requestLogKey{}, info)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func requestLogFromContext(ctx context.Context) *requestLogInfo {
	if ctx == nil {
		return nil
	}
	info, _ := ctx.Value(requestLogKey{}).(*requestLogInfo)
	return info
}

// setAPIErrorHostID records the host involved in the request so the error log
// line can include it even for routes that only carry a group id.
func setAPIErrorHostID(ctx context.Context, hostID string) {
	hostID = strings.TrimSpace(hostID)
	if hostID == "" {
		return
	}
	info := requestLogFromContext(ctx)
	if info == nil {
		return
	}
	info.mu.Lock()
	if info.hostID == "" {
		info.hostID = hostID
	}
	info.mu.Unlock()
}

func (info *requestLogInfo) hostIDValue() string {
	if info == nil {
		return ""
	}
	info.mu.Lock()
	defer info.mu.Unlock()
	return info.hostID
}

func hostIDFromPath(r *http.Request) string {
	if r == nil {
		return ""
	}
	segments := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	for index := 0; index+1 < len(segments); index++ {
		if segments[index] == "hosts" && segments[index+1] != "" {
			return segments[index+1]
		}
	}
	return strings.TrimSpace(r.URL.Query().Get("hostId"))
}

func writeAPIErrorDetails(
	w http.ResponseWriter,
	r *http.Request,
	status int,
	code, message string,
	details json.RawMessage,
) {
	requestID := randomHex(8)
	info := requestLogFromContext(r.Context())
	if info != nil && info.requestID != "" {
		requestID = info.requestID
	}
	body := map[string]any{
		"code":      code,
		"message":   message,
		"requestId": requestID,
	}
	if len(details) > 0 {
		body["details"] = details
	}
	if info != nil && info.logger != nil {
		hostID := info.hostIDValue()
		if hostID == "" {
			hostID = hostIDFromPath(r)
		}
		attrs := []any{
			"requestId", requestID,
			"method", r.Method,
			"path", r.URL.Path,
			"status", status,
			"code", code,
			"message", message,
		}
		if r.Pattern != "" {
			attrs = append(attrs, "route", r.Pattern)
		}
		if hostID != "" {
			attrs = append(attrs, "hostId", hostID)
		}
		if len(details) > 0 {
			attrs = append(attrs, "details", string(details))
		}
		if status >= http.StatusInternalServerError {
			info.logger.Error("api error response", attrs...)
		} else {
			info.logger.Warn("api error response", attrs...)
		}
	}
	writeJSON(w, status, map[string]any{"error": body})
}

func mapAPIErrorDetails(err error) (int, string, string, json.RawMessage) {
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) {
		code := protocol.ErrInternal
		if rpc.Data != nil && rpc.Data.Code != "" {
			code = rpc.Data.Code
		}
		if rpc.Code == protocol.CodeMethodNotFound {
			return http.StatusBadGateway, protocol.ErrHostUnsupported,
				"host does not support this operation (upgrade the host)", nil
		}
		var details json.RawMessage
		if rpc.Data != nil {
			details = rpc.Data.Details
		}
		return statusForCode(code), code, rpc.Message, details
	}
	status, code, message := mapAPIError(err)
	return status, code, message, nil
}

func mapAPIError(err error) (int, string, string) {
	var rpc *protocol.RPCError
	if errors.As(err, &rpc) {
		if rpc.Code == protocol.CodeMethodNotFound {
			return http.StatusBadGateway, protocol.ErrHostUnsupported,
				"host does not support this operation (upgrade the host)"
		}
		code := protocol.ErrInternal
		if rpc.Data != nil && rpc.Data.Code != "" {
			code = rpc.Data.Code
		}
		return statusForCode(code), code, rpc.Message
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return http.StatusGatewayTimeout, protocol.ErrHostTimeout, "host request timed out"
	}
	if errors.Is(err, ErrNotFound) {
		return http.StatusNotFound, "not_found", "not found"
	}
	if errors.Is(err, ErrInvalidEnrollment) {
		return http.StatusUnauthorized, protocol.ErrUnauthorized, "invalid enrollment token"
	}
	switch {
	case errors.Is(err, ErrInvalidCredentials):
		return http.StatusUnauthorized, protocol.ErrInvalidCredentials, "invalid credentials"
	case errors.Is(err, ErrAccountDisabled):
		return http.StatusForbidden, protocol.ErrAccountDisabled, "account is disabled"
	case errors.Is(err, ErrPasswordChangeRequired):
		return http.StatusForbidden, protocol.ErrPasswordChangeRequired, "password change is required"
	case errors.Is(err, ErrCSRF):
		return http.StatusForbidden, protocol.ErrCSRFInvalid, "invalid csrf token"
	case errors.Is(err, ErrSetupComplete):
		return http.StatusConflict, protocol.ErrSetupComplete, "setup is already complete"
	case errors.Is(err, ErrLastAdmin):
		return http.StatusConflict, protocol.ErrLastAdmin, "cannot remove the last active admin"
	case errors.Is(err, ErrUsernameTaken):
		return http.StatusConflict, protocol.ErrUsernameTaken, "username is already taken"
	case errors.Is(err, ErrUserNotFound):
		return http.StatusNotFound, protocol.ErrUserNotFound, "user not found"
	case errors.Is(err, ErrInvalidPassword):
		return http.StatusBadRequest, protocol.ErrInvalidPassword, err.Error()
	}
	var configErr *provider.ConfigError
	if errors.As(err, &configErr) || errors.Is(err, provider.ErrInvalidConfig) {
		return http.StatusBadRequest, protocol.ErrProviderInvalid, err.Error()
	}
	var optionsErr *provider.OptionsError
	if errors.As(err, &optionsErr) {
		return http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error()
	}
	return http.StatusInternalServerError, protocol.ErrInternal, "internal error"
}

func statusForCode(code string) int {
	switch code {
	case protocol.ErrUnauthorized, protocol.ErrInvalidCredentials:
		return http.StatusUnauthorized
	case protocol.ErrForbidden, protocol.ErrAccountDisabled,
		protocol.ErrPasswordChangeRequired, protocol.ErrCSRFInvalid:
		return http.StatusForbidden
	case protocol.ErrHostOffline:
		return http.StatusServiceUnavailable
	case protocol.ErrHostTimeout:
		return http.StatusGatewayTimeout
	case protocol.ErrHostBusy, protocol.ErrAPIBusy, protocol.ErrHostCapacity:
		return http.StatusServiceUnavailable
	case protocol.ErrRateLimited, protocol.ErrUploadLimit:
		return http.StatusTooManyRequests
	case protocol.ErrNotFound, protocol.ErrGroupNotFound,
		protocol.ErrBotNotFound,
		protocol.ErrSessionNotFound, protocol.ErrProviderNotFound,
		protocol.ErrRepoNotFound, protocol.ErrWorktreeNotFound,
		protocol.ErrPathNotFound, protocol.ErrOperationNotFound, protocol.ErrUserNotFound,
		protocol.ErrTrashEntryMissing, protocol.ErrRevisionNotFound,
		protocol.ErrChatRequestNotFound, protocol.ErrChatQueueNotFound,
		protocol.ErrChatAttachmentNotFound, protocol.ErrUploadNotFound,
		protocol.ErrReviewNotFound:
		return http.StatusNotFound
	case protocol.ErrConflict, protocol.ErrQuotaExceeded,
		protocol.ErrGroupConflict, protocol.ErrGroupMemberConflict, protocol.ErrGroupLastLocalMember,
		protocol.ErrBotConflict, protocol.ErrBotHarnessConfirmRequired, protocol.ErrWorkerLimit, protocol.ErrProviderResolve,
		protocol.ErrFileChanged, protocol.ErrAlreadyExists, protocol.ErrNotEmpty,
		protocol.ErrStaleGitStatus, protocol.ErrUnresolvedConflicts, protocol.ErrIndexLocked,
		protocol.ErrNothingToCommit, protocol.ErrNoUpstream, protocol.ErrNoRemote,
		protocol.ErrNonFastForward, protocol.ErrNoGitOperation,
		protocol.ErrChatRequestResolved, protocol.ErrChatTurnNotActive, protocol.ErrChatTurnActive,
		protocol.ErrChatHandoffUnavailable, protocol.ErrUploadOffset, protocol.ErrUploadIncomplete,
		protocol.ErrReviewCommentSent, protocol.ErrAgentNotReady, protocol.ErrAgentNeedsInput:
		return http.StatusConflict
	case errPathBusy:
		return http.StatusConflict
	case protocol.ErrStorageNoSpace:
		return http.StatusInsufficientStorage
	case protocol.ErrFileTooLarge:
		return http.StatusRequestEntityTooLarge
	case protocol.ErrUnsupportedMedia:
		return http.StatusUnsupportedMediaType
	case protocol.ErrSessionLive, protocol.ErrSessionStarting, protocol.ErrSessionNotLive,
		protocol.ErrTerminalUnavailable, protocol.ErrStaleIncarnation, protocol.ErrInputLeaseHeld,
		protocol.ErrRepoExists, protocol.ErrWorktreeHasSessions, protocol.ErrWorktreePrimary,
		protocol.ErrWorktreeLocked, protocol.ErrWorktreeNotReady, protocol.ErrWorktreeInconsistent,
		protocol.ErrWorktreeNotMerged, protocol.ErrWorktreeDirty, protocol.ErrWorktreeInUse,
		protocol.ErrBranchExists, protocol.ErrSetupRequired, protocol.ErrSetupComplete,
		protocol.ErrLastAdmin, protocol.ErrUsernameTaken, protocol.ErrRepoNotReady,
		protocol.ErrCloneDestinationExists, protocol.ErrCloneBusy,
		protocol.ErrCredentialExpired, protocol.ErrRepoHasSessions:
		return http.StatusConflict
	case protocol.ErrProviderInvalid, protocol.ErrInvalidRequest, protocol.ErrUnsupportedVersion,
		protocol.ErrRepoEmpty, protocol.ErrRepoBare, protocol.ErrRepoDetached,
		protocol.ErrRepoNotPrimary, protocol.ErrRepoNotGit, protocol.ErrBranchNotFound,
		protocol.ErrNotDirectory, protocol.ErrNotAFile, protocol.ErrInvalidPassword,
		protocol.ErrGitIdentityMissing, protocol.ErrGitAuthRequired,
		protocol.ErrCloneInvalidName, protocol.ErrInvalidQuery,
		protocol.ErrNotChatSession, protocol.ErrNotTerminalSession, protocol.ErrNotAgentSession,
		protocol.ErrUnsupportedPermissionMode,
		protocol.ErrChatAttachmentInvalid, protocol.ErrChatAttachmentUnsupported,
		protocol.ErrChatCommandsUnsupported, protocol.ErrChatBackgroundTaskUnsupported:
		return http.StatusBadRequest
	case protocol.ErrLaunchFailed, protocol.ErrWorktreeRemoveFailed, protocol.ErrTrustFailed,
		protocol.ErrGitInitFailed, protocol.ErrGitCommitFailed,
		protocol.ErrSSHHostKeyUnknown, protocol.ErrSSHTrustFailed,
		protocol.ErrCredentialPersist, protocol.ErrSymlinkUnsupported,
		protocol.ErrCrossDevice, protocol.ErrWatchUnsupported, protocol.ErrWatchLimit,
		protocol.ErrApplyPatchFailed, protocol.ErrGitFailed,
		protocol.ErrTrashUnavailable:
		return http.StatusUnprocessableEntity
	case protocol.ErrRepoUnavailable, protocol.ErrGitNetworkFailed, protocol.ErrGitProxyFailed,
		protocol.ErrSSHUnavailable, protocol.ErrHostUnsupported,
		protocol.ErrChatUnavailable, protocol.ErrBridgeExited:
		return http.StatusServiceUnavailable
	case protocol.ErrInternal:
		return http.StatusInternalServerError
	default:
		return http.StatusBadGateway
	}
}

func (s *Server) handleHostUpgrade(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TargetVersion string `json:"targetVersion"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if strings.TrimSpace(body.TargetVersion) == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "targetVersion is required")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	var result protocol.HostUpgradeResult
	if err := s.callHost(r.Context(), conn, protocol.MethodHostUpgrade, protocol.HostUpgradeParams{
		TargetVersion: strings.TrimSpace(body.TargetVersion),
	}, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
