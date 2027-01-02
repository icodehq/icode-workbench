package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	maxActiveBotWorkers = 4
	maxWorkerPrompt     = 1 << 20
	maxWorkerReport     = 128 << 10
	maxWorkerTitleRunes = 200
	// workerAutoCleanGrace is how long a settled worker-created worktree must
	// stay untouched before automatic cleanup may consider it.
	workerAutoCleanGrace = 24 * time.Hour
	// defaultAutoCleanInterval is the low-frequency sweep cadence.
	defaultAutoCleanInterval = 30 * time.Minute
)

// WorkerSnapshot is the API/UI/CLI view of one Bot-dispatched repository worker.
type WorkerSnapshot struct {
	ID             string                `json:"id"`
	BotHostID      string                `json:"botHostId"`
	BotID          string                `json:"botId"`
	BotChatID      string                `json:"botChatId"`
	HostID         string                `json:"hostId"`
	HostName       string                `json:"hostName"`
	HostOnline     bool                  `json:"hostOnline"`
	RepoID         string                `json:"repoId"`
	RepoName       string                `json:"repoName"`
	WorktreeID     string                `json:"worktreeId,omitempty"`
	WorktreePath   string                `json:"worktreePath,omitempty"`
	Branch         string                `json:"branch,omitempty"`
	Placement      string                `json:"placement,omitempty"`
	SessionID      string                `json:"sessionId,omitempty"`
	TurnID         string                `json:"turnId,omitempty"`
	Title          string                `json:"title"`
	Prompt         string                `json:"prompt"`
	Harness        string                `json:"harness,omitempty"`
	Model          string                `json:"model,omitempty"`
	Status         string                `json:"status"`
	Report         string                `json:"report,omitempty"`
	Error          string                `json:"error,omitempty"`
	WaitReason     string                `json:"waitReason,omitempty"`
	PendingRequest *WorkerPendingRequest `json:"pendingRequest,omitempty"`
	FilesChanged   int                   `json:"filesChanged,omitempty"`
	Additions      int                   `json:"additions,omitempty"`
	Deletions      int                   `json:"deletions,omitempty"`
	CreatedAt      time.Time             `json:"createdAt"`
	UpdatedAt      time.Time             `json:"updatedAt"`
	EndedAt        *time.Time            `json:"endedAt,omitempty"`
	CleanedAt      *time.Time            `json:"cleanedAt,omitempty"`
	AutoCleaned    bool                  `json:"autoCleaned,omitempty"`
}

// BotRepoHost is one host's repositories in the Bot CLI repo list.
type BotRepoHost struct {
	HostID string                  `json:"hostId"`
	Host   string                  `json:"hostName"`
	Online bool                    `json:"online"`
	Repos  []protocol.RepoSnapshot `json:"repos"`
	Error  string                  `json:"error,omitempty"`
}

type workerStartInput struct {
	HostID  string `json:"hostId"`
	RepoID  string `json:"repoId"`
	Title   string `json:"title"`
	Prompt  string `json:"prompt"`
	Branch  string `json:"branch,omitempty"`
	BaseRef string `json:"baseRef,omitempty"`
	// Worktree selects an existing managed worktree by ID or "branch:<name>".
	// WorktreeID is accepted as an alias for the ID form.
	Worktree   string `json:"worktree,omitempty"`
	WorktreeID string `json:"worktreeId,omitempty"`
}

type botDispatchService struct {
	s                 *Server
	interval          time.Duration
	autoCleanInterval time.Duration
	now               func() time.Time

	autoCleanRunning atomic.Bool
	autoCleanWG      sync.WaitGroup
	opMu             sync.Mutex
	ctx              context.Context
	cancel           context.CancelFunc
	done             chan struct{}
	once             sync.Once
}

func newBotDispatchService(s *Server, interval time.Duration) *botDispatchService {
	if interval <= 0 {
		interval = time.Second
	}
	autoCleanInterval := s.opts.DispatchAutoCleanInterval
	if autoCleanInterval <= 0 {
		autoCleanInterval = defaultAutoCleanInterval
	}
	return &botDispatchService{
		s: s, interval: interval, autoCleanInterval: autoCleanInterval,
		now: s.opts.Now, done: make(chan struct{}),
	}
}

func (d *botDispatchService) Start() {
	if d.cancel != nil {
		return
	}
	d.ctx, d.cancel = context.WithCancel(context.Background())
	go d.run()
}

func (d *botDispatchService) Stop() {
	d.once.Do(func() {
		if d.cancel != nil {
			d.cancel()
		}
		if d.ctx != nil {
			<-d.done
		} else {
			close(d.done)
		}
	})
}

func (d *botDispatchService) run() {
	defer func() {
		d.autoCleanWG.Wait()
		close(d.done)
	}()
	cutoff := d.now().Add(-10 * time.Minute)
	_ = d.s.store.failStaleStartingBotDispatches(d.ctx, cutoff, d.now())
	d.pollActiveWorkers(d.ctx)
	d.deliverPendingMail(d.ctx)
	d.deliverPendingReceipts(d.ctx)
	ticker := time.NewTicker(d.interval)
	defer ticker.Stop()
	autoTicker := time.NewTicker(d.autoCleanInterval)
	defer autoTicker.Stop()
	for {
		select {
		case <-d.ctx.Done():
			return
		case <-ticker.C:
			d.pollActiveWorkers(d.ctx)
			d.deliverPendingMail(d.ctx)
			d.deliverPendingReceipts(d.ctx)
		case <-autoTicker.C:
			d.triggerAutoClean()
		}
	}
}

func (d *botDispatchService) triggerAutoClean() {
	if !d.autoCleanRunning.CompareAndSwap(false, true) {
		return
	}
	d.autoCleanWG.Add(1)
	go func() {
		defer d.autoCleanWG.Done()
		defer d.autoCleanRunning.Store(false)
		d.autoCleanWorkers(d.ctx)
	}()
}

func (d *botDispatchService) callHost(ctx context.Context, hostID, method string, params, result any, timeout time.Duration) error {
	conn, ok := d.s.hosts.Connection(hostID)
	if !ok {
		return protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return conn.Call(callCtx, method, params, result)
}

func rpcErrorCode(err error) string {
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) {
		return ""
	}
	if rpc.Data != nil && rpc.Data.Code != "" {
		return rpc.Data.Code
	}
	if rpc.Code == protocol.CodeMethodNotFound {
		return protocol.ErrHostUnsupported
	}
	return ""
}

func (d *botDispatchService) hostMap(ctx context.Context) map[string]HostInfo {
	out := make(map[string]HostInfo)
	hosts, err := d.s.hosts.List(ctx)
	if err != nil {
		return out
	}
	for _, host := range hosts {
		out[host.ID] = host
	}
	return out
}

func (d *botDispatchService) snapshot(rec BotDispatch, hosts map[string]HostInfo) WorkerSnapshot {
	host := hosts[rec.TargetHostID]
	name := host.Name
	if name == "" {
		name = rec.TargetHostID
	}
	return WorkerSnapshot{
		ID: rec.ID, BotHostID: rec.BotHostID, BotID: rec.BotID, BotChatID: rec.BotChatID,
		HostID: rec.TargetHostID, HostName: name, HostOnline: host.Online,
		RepoID: rec.RepoID, RepoName: rec.RepoName,
		WorktreeID: rec.WorktreeID, WorktreePath: rec.WorktreePath, Branch: rec.Branch,
		Placement: normalizeWorkerPlacement(rec.Placement),
		SessionID: rec.SessionID, TurnID: rec.TurnID, Title: rec.Title, Prompt: rec.Prompt,
		Harness: rec.Harness, Model: rec.Model, Status: rec.Status,
		Report: rec.Report, Error: rec.Error, WaitReason: rec.WaitReason,
		PendingRequest: decodeWorkerPendingRequest(rec.PendingRequest),
		FilesChanged:   rec.FilesChanged, Additions: rec.Additions, Deletions: rec.Deletions,
		CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt, EndedAt: rec.EndedAt,
		CleanedAt: rec.CleanedAt, AutoCleaned: rec.AutoCleaned,
	}
}

func clipText(value string, max int) string {
	if len(value) <= max {
		return value
	}
	cut := value[:max]
	for len(cut) > 0 && !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return cut + "…"
}

func (d *botDispatchService) list(ctx context.Context, botHostID, botID string, limit int) ([]WorkerSnapshot, error) {
	records, err := d.s.store.listBotDispatchesForBot(ctx, botHostID, botID, limit)
	if err != nil {
		return nil, err
	}
	hosts := d.hostMap(ctx)
	out := make([]WorkerSnapshot, 0, len(records))
	for _, rec := range records {
		// Lists are polled by the UI and directory; keep them light. Single
		// worker reads return the full prompt and report.
		snap := d.snapshot(rec, hosts)
		snap.Prompt = clipText(snap.Prompt, 600)
		snap.Report = clipText(snap.Report, 1000)
		out = append(out, snap)
	}
	return out, nil
}

func (d *botDispatchService) getScoped(ctx context.Context, botHostID, botID, workerID string) (BotDispatch, WorkerSnapshot, error) {
	rec, err := d.s.store.getBotDispatch(ctx, workerID)
	if err != nil {
		return BotDispatch{}, WorkerSnapshot{}, err
	}
	if rec.BotHostID != botHostID || rec.BotID != botID {
		return BotDispatch{}, WorkerSnapshot{}, ErrNotFound
	}
	hosts := d.hostMap(ctx)
	return rec, d.snapshot(rec, hosts), nil
}

func trimOrError(value, field string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, field+" is required")
	}
	return trimmed, nil
}

func validateWorkerTitle(title string) (string, error) {
	title, err := trimOrError(title, "title")
	if err != nil {
		return "", err
	}
	if utf8.RuneCountInString(title) > maxWorkerTitleRunes {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, "title is too long")
	}
	return title, nil
}

func validateWorkerPrompt(prompt string) (string, error) {
	prompt, err := trimOrError(prompt, "prompt")
	if err != nil {
		return "", err
	}
	if len(prompt) > maxWorkerPrompt {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, "prompt is too large")
	}
	return prompt, nil
}

func (d *botDispatchService) grantProvider(ctx context.Context, conn *HostConn, providerID string) error {
	if providerID == "" {
		return nil
	}
	if _, err := d.s.providers.Get(ctx, providerID); err != nil {
		return protocol.Errorf(protocol.ErrProviderResolve,
			"The provider this worker uses is no longer available. Re-add it in Settings → Providers.")
	}
	conn.Grant(providerID)
	return nil
}

func ambiguousHostError(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return true
	}
	switch rpcErrorCode(err) {
	case protocol.ErrHostOffline, protocol.ErrHostTimeout, protocol.ErrAPIOffline, protocol.ErrHostBusy:
		return true
	}
	return false
}

func (d *botDispatchService) start(ctx context.Context, auth botCLIAuth, input workerStartInput) (WorkerSnapshot, error) {
	hostID, err := trimOrError(input.HostID, "hostId")
	if err != nil {
		return WorkerSnapshot{}, err
	}
	repoID, err := trimOrError(input.RepoID, "repoId")
	if err != nil {
		return WorkerSnapshot{}, err
	}
	title, err := validateWorkerTitle(input.Title)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	prompt, err := validateWorkerPrompt(input.Prompt)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	worktreeSpec, err := workerStartWorktreeSpec(input)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	if worktreeSpec != "" && (strings.TrimSpace(input.Branch) != "" || strings.TrimSpace(input.BaseRef) != "") {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worktree cannot be combined with branch or baseRef")
	}
	d.opMu.Lock()
	defer d.opMu.Unlock()

	targetConn, ok := d.s.hosts.Connection(hostID)
	if !ok {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "target host is offline")
	}
	if _, ok := d.s.hosts.Connection(auth.HostID); !ok {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "the bot's host is offline")
	}
	var bot protocol.BotSnapshot
	if err := d.callHost(ctx, auth.HostID, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: auth.BotID}, &bot, 15*time.Second); err != nil {
		return WorkerSnapshot{}, err
	}
	var chats protocol.BotChatsResult
	if err := d.callHost(ctx, auth.HostID, protocol.MethodBotChats,
		protocol.BotIDParams{BotID: auth.BotID}, &chats, 15*time.Second); err != nil {
		return WorkerSnapshot{}, err
	}
	chatFound := false
	for _, chat := range chats.Sessions {
		if chat.ID == auth.ChatID {
			chatFound = true
			break
		}
	}
	if !chatFound {
		// Group room seats are hidden from the Bot's Home chat list; accept any
		// chat session that belongs to the Bot when the listing misses it.
		var seat protocol.SessionSnapshot
		if err := d.callHost(ctx, auth.HostID, protocol.MethodSessionGet,
			protocol.SessionIDParams{SessionID: auth.ChatID}, &seat, 15*time.Second); err == nil &&
			seat.BotID == auth.BotID && seat.Kind == "chat" {
			chatFound = true
		}
	}
	if !chatFound {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrSessionNotFound, "bot chat was not found")
	}
	var repo protocol.RepoSnapshot
	if err := d.callHost(ctx, hostID, protocol.MethodRepoGet,
		protocol.RepoIDParams{RepoID: repoID}, &repo, 15*time.Second); err != nil {
		return WorkerSnapshot{}, err
	}
	if repo.Preparation != nil && repo.Preparation.State != "ready" {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrRepoNotReady, "repository is still preparing")
	}
	if !repo.Available {
		message := "repository is unavailable"
		if repo.Problem != "" {
			message = repo.Problem
		}
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrRepoUnavailable, message)
	}
	placement := workerPlacementNew
	existingWorktreeID := ""
	if worktreeSpec != "" {
		worktree, err := d.resolveExistingWorktree(ctx, hostID, repo.ID, worktreeSpec)
		if err != nil {
			return WorkerSnapshot{}, err
		}
		placement = workerPlacementExisting
		existingWorktreeID = worktree.ID
	}
	if err := d.grantProvider(ctx, targetConn, bot.ProviderID); err != nil {
		return WorkerSnapshot{}, err
	}
	count, err := d.s.store.countActiveBotDispatches(ctx, auth.HostID, auth.BotID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	if count >= maxActiveBotWorkers {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrWorkerLimit,
			fmt.Sprintf("this bot already has %d active workers; wait for one to finish or stop one first", maxActiveBotWorkers))
	}
	now := d.now().UTC()
	rec := BotDispatch{
		ID: "wrk_" + randomHex(16), BotHostID: auth.HostID, BotID: auth.BotID, BotChatID: auth.ChatID,
		TargetHostID: hostID, RepoID: repo.ID, RepoName: repo.Name,
		WorktreeID: existingWorktreeID, Placement: placement,
		Title: title, Prompt: prompt,
		Harness: bot.Harness, ProviderID: bot.ProviderID, PermissionMode: bot.PermissionMode, Model: bot.Model,
		Status: botDispatchStarting, CreatedAt: now, UpdatedAt: now,
	}
	if err := d.s.store.insertBotDispatch(ctx, rec); err != nil {
		return WorkerSnapshot{}, err
	}
	if link, ok, linkErr := d.s.store.findActiveGroupTurnForSession(ctx, auth.ChatID); linkErr != nil {
		d.s.logger.Warn("worker group link lookup failed", "worker", rec.ID, "error", linkErr)
	} else if ok {
		link.DispatchID = rec.ID
		link.CreatedAt = now
		link.UpdatedAt = now
		if err := d.s.store.upsertBotGroupWorkerLink(ctx, link); err != nil {
			d.s.logger.Warn("worker group link could not be stored", "worker", rec.ID, "error", err)
		} else if d.s.groups != nil {
			d.s.groups.hub.markAll()
			d.s.groups.hub.markGroup(link.GroupID)
		}
	}
	started := protocol.WorkerStartParams{
		RepoID: repo.ID, WorktreeID: existingWorktreeID,
		Branch: strings.TrimSpace(input.Branch), BaseRef: strings.TrimSpace(input.BaseRef),
		Title: title, Prompt: prompt, Harness: bot.Harness, ProviderID: bot.ProviderID,
		PermissionMode: bot.PermissionMode, Model: bot.Model,
	}
	// Worker start mutates host state. Once dispatched, finish it on a detached
	// timeout so a dropped CLI connection cannot orphan the worker untracked.
	opCtx, opCancel := context.WithTimeout(context.Background(), 170*time.Second)
	defer opCancel()
	var startedResult protocol.WorkerStartResult
	if err := d.callHost(opCtx, hostID, protocol.MethodWorkerStart, started, &startedResult, 150*time.Second); err != nil {
		if ambiguousHostError(err) {
			_ = d.s.store.failBotDispatchStarting(context.Background(), rec.ID,
				"worker start was interrupted: "+err.Error(), d.now().UTC())
			d.markWorkerGroupChanged(context.Background(), rec.ID)
		} else {
			d.markWorkerGroupChanged(ctx, rec.ID)
			_ = d.s.store.deleteBotDispatch(context.Background(), rec.ID)
		}
		return WorkerSnapshot{}, err
	}
	now = d.now().UTC()
	if err := d.s.store.markBotDispatchRunning(opCtx, rec.ID,
		startedResult.Worktree.ID, startedResult.Worktree.Path, startedResult.Worktree.Branch,
		startedResult.Session.ID, startedResult.TurnID, now); err != nil {
		stopCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_ = d.callHost(stopCtx, hostID, protocol.MethodWorkerStop,
			protocol.WorkerStopParams{SessionID: startedResult.Session.ID}, nil, 10*time.Second)
		cancel()
		_ = d.s.store.failBotDispatchStarting(context.Background(), rec.ID, "worker state could not be saved", now)
		d.markWorkerGroupChanged(context.Background(), rec.ID)
		return WorkerSnapshot{}, err
	}
	d.markWorkerGroupChanged(opCtx, rec.ID)
	rec, err = d.s.store.getBotDispatch(opCtx, rec.ID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	return d.snapshot(rec, d.hostMap(opCtx)), nil
}

// markWorkerGroupChanged notifies group subscribers when a room-linked worker
// changes so worker cards and the Items panel refresh without polling.
func (d *botDispatchService) markWorkerGroupChanged(ctx context.Context, dispatchID string) {
	if d.s.groups == nil || dispatchID == "" {
		return
	}
	link, ok, err := d.s.store.getBotGroupWorkerLink(ctx, dispatchID)
	if err != nil || !ok {
		return
	}
	d.s.groups.hub.markAll()
	d.s.groups.hub.markGroup(link.GroupID)
}

func workerStartWorktreeSpec(input workerStartInput) (string, error) {
	worktree := strings.TrimSpace(input.Worktree)
	byID := strings.TrimSpace(input.WorktreeID)
	if worktree != "" && byID != "" && worktree != byID {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, "worktree and worktreeId disagree")
	}
	if worktree == "" {
		worktree = byID
	}
	return worktree, nil
}

// resolveExistingWorktree resolves a worktree ID or "branch:<name>" against
// the target repository's managed worktrees.
func (d *botDispatchService) resolveExistingWorktree(ctx context.Context, hostID, repoID, spec string) (protocol.WorktreeSnapshot, error) {
	var result protocol.WorktreeListResult
	if err := d.callHost(ctx, hostID, protocol.MethodWorktreeList,
		protocol.WorktreeListParams{RepoID: repoID}, &result, 15*time.Second); err != nil {
		return protocol.WorktreeSnapshot{}, err
	}
	branch := ""
	if strings.HasPrefix(spec, "branch:") {
		branch = strings.TrimSpace(strings.TrimPrefix(spec, "branch:"))
		if branch == "" {
			return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worktree branch name is required after branch:")
		}
	}
	var match *protocol.WorktreeSnapshot
	for i := range result.Worktrees {
		worktree := &result.Worktrees[i]
		if branch != "" {
			if worktree.Branch == branch {
				match = worktree
				break
			}
		} else if worktree.ID == spec {
			match = worktree
			break
		}
	}
	if match == nil {
		if branch != "" {
			return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrWorktreeNotFound,
				fmt.Sprintf("no worktree uses branch %q in this repository", branch))
		}
		return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrWorktreeNotFound,
			fmt.Sprintf("worktree %q was not found in this repository", spec))
	}
	if match.RepoID != "" && match.RepoID != repoID {
		return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest,
			fmt.Sprintf("worktree %q does not belong to this repository", match.ID))
	}
	if match.Kind != "managed" {
		return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest,
			fmt.Sprintf("worktree %q is the primary checkout; choose a managed worktree", match.ID))
	}
	if match.State != "ready" {
		return protocol.WorktreeSnapshot{}, protocol.Errorf(protocol.ErrWorktreeNotReady,
			fmt.Sprintf("worktree %q is not ready", match.ID))
	}
	return *match, nil
}

func (d *botDispatchService) send(ctx context.Context, auth botCLIAuth, workerID, prompt string) (WorkerSnapshot, error) {
	prompt, err := validateWorkerPrompt(prompt)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, _, err := d.getScoped(ctx, auth.HostID, auth.BotID, workerID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	switch rec.Status {
	case botDispatchStarting, botDispatchRunning, botDispatchWaiting:
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worker is still active")
	}
	if rec.CleanedAt != nil {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worker was cleaned up")
	}
	if rec.SessionID == "" {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worker has no session to continue")
	}
	targetConn, ok := d.s.hosts.Connection(rec.TargetHostID)
	if !ok {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "target host is offline")
	}
	opCtx, opCancel := context.WithTimeout(context.Background(), 170*time.Second)
	defer opCancel()
	if err := d.grantProvider(opCtx, targetConn, rec.ProviderID); err != nil {
		return WorkerSnapshot{}, err
	}
	var result protocol.WorkerSendResult
	if err := d.callHost(opCtx, rec.TargetHostID, protocol.MethodWorkerSend,
		protocol.WorkerSendParams{SessionID: rec.SessionID, Prompt: prompt}, &result, 150*time.Second); err != nil {
		return WorkerSnapshot{}, err
	}
	now := d.now().UTC()
	updated, err := d.s.store.markBotDispatchSend(opCtx, rec.ID, result.TurnID, now)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	if !updated {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worker changed state while sending")
	}
	_ = d.s.store.dropPendingBotMailForDispatch(opCtx, rec.ID, "worker continued", now)
	if link, ok, linkErr := d.s.store.findActiveGroupTurnForSession(opCtx, auth.ChatID); linkErr != nil {
		d.s.logger.Warn("worker group link lookup failed", "worker", rec.ID, "error", linkErr)
	} else if ok {
		link.DispatchID = rec.ID
		link.CreatedAt = now
		link.UpdatedAt = now
		if err := d.s.store.upsertBotGroupWorkerLink(opCtx, link); err != nil {
			d.s.logger.Warn("worker group link could not be stored", "worker", rec.ID, "error", err)
		}
	}
	d.markWorkerGroupChanged(opCtx, rec.ID)
	rec, err = d.s.store.getBotDispatch(opCtx, rec.ID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	rec.Prompt = prompt
	_ = d.s.store.updateBotDispatchPrompt(opCtx, rec.ID, prompt, now)
	return d.snapshot(rec, d.hostMap(opCtx)), nil
}

func (d *botDispatchService) stop(ctx context.Context, botHostID, botID, workerID string) (WorkerSnapshot, error) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, snap, err := d.getScoped(ctx, botHostID, botID, workerID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	switch rec.Status {
	case botDispatchCompleted, botDispatchFailed, botDispatchStopped:
		return snap, nil
	}
	opCtx, opCancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer opCancel()
	if rec.SessionID != "" {
		if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "target host is offline")
		}
		err := d.callHost(opCtx, rec.TargetHostID, protocol.MethodWorkerStop,
			protocol.WorkerStopParams{SessionID: rec.SessionID}, nil, 30*time.Second)
		if err != nil && rpcErrorCode(err) != protocol.ErrSessionNotFound {
			return WorkerSnapshot{}, err
		}
	}
	now := d.now().UTC()
	stopped, err := d.s.store.stopBotDispatch(opCtx, rec.ID, now)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	if !stopped {
		rec, snap, err = d.getScoped(opCtx, botHostID, botID, workerID)
		return snap, err
	}
	pending := decodeWorkerPendingRequest(rec.PendingRequest)
	_ = d.s.store.dropPendingBotMailForDispatch(opCtx, rec.ID, "worker stopped", now)
	if pending != nil {
		d.recordWorkerStoppedReceipt(opCtx, rec, pending, "you")
	}
	d.markWorkerGroupChanged(opCtx, rec.ID)
	rec, snap, err = d.getScoped(opCtx, botHostID, botID, workerID)
	return snap, err
}

// cleanup removes a settled worker's session and worktree on its host while
// keeping the dispatch record and its report. Repeated cleanups are idempotent.
func (d *botDispatchService) cleanup(ctx context.Context, botHostID, botID, workerID string, deleteBranch bool) (WorkerSnapshot, error) {
	snap, _, err := d.cleanupWithWarnings(ctx, botHostID, botID, workerID, deleteBranch)
	return snap, err
}

// cleanupWithWarnings is cleanup plus non-fatal warnings for the caller (for
// example when the worktree was removed but the branch could not be deleted).
func (d *botDispatchService) cleanupWithWarnings(ctx context.Context, botHostID, botID, workerID string, deleteBranch bool) (WorkerSnapshot, []string, error) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, snap, err := d.getScoped(ctx, botHostID, botID, workerID)
	if err != nil {
		return WorkerSnapshot{}, nil, err
	}
	if rec.CleanedAt != nil {
		return snap, nil, nil
	}
	switch rec.Status {
	case botDispatchCompleted, botDispatchFailed, botDispatchStopped:
	default:
		return WorkerSnapshot{}, nil, protocol.Errorf(protocol.ErrInvalidRequest, "worker is still active")
	}
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return WorkerSnapshot{}, nil, protocol.Errorf(protocol.ErrHostOffline, "target host is offline")
	}
	var warnings []string
	if normalizeWorkerPlacement(rec.Placement) == workerPlacementExisting {
		// Existing-placement workers share their worktree and branch with other
		// sessions, so cleanup removes only the worker's own session.
		if rec.SessionID != "" {
			if err := d.removeWorkerSession(rec); err != nil {
				return WorkerSnapshot{}, nil, err
			}
		}
		return d.markWorkerCleaned(botHostID, botID, workerID, rec.ID, warnings)
	}
	if rec.WorktreeID == "" {
		return WorkerSnapshot{}, nil, protocol.Errorf(protocol.ErrInvalidRequest, "worker has no worktree to clean up")
	}
	opCtx, opCancel := context.WithTimeout(context.Background(), 190*time.Second)
	defer opCancel()
	var result protocol.RemoveWorktreeResult
	err = d.callHost(opCtx, rec.TargetHostID, protocol.MethodWorktreeRemove,
		protocol.WorktreeRemoveParams{
			WorktreeID: rec.WorktreeID, DeleteBranch: deleteBranch, RemoveSessions: true,
		}, &result, 180*time.Second)
	if err != nil {
		// The worktree record may already be gone (for example after a manual
		// cleanup); that still satisfies cleanup, so marking cleaned is safe.
		if rpcErrorCode(err) != protocol.ErrWorktreeNotFound {
			return WorkerSnapshot{}, nil, err
		}
		d.s.logger.Debug("worker cleanup: worktree was already removed",
			"worker", rec.ID, "worktree", rec.WorktreeID)
	}
	if result.BranchDeleteError != "" {
		warning := "branch was not deleted: " + result.BranchDeleteError
		if strings.TrimSpace(rec.Branch) != "" {
			warning = "branch " + rec.Branch + " was not deleted: " + result.BranchDeleteError
		}
		warnings = append(warnings, warning)
		d.s.logger.Warn("worker cleanup: branch was not deleted",
			"worker", rec.ID, "branch", rec.Branch, "error", result.BranchDeleteError)
	}
	return d.markWorkerCleaned(botHostID, botID, workerID, rec.ID, warnings)
}

func (d *botDispatchService) markWorkerCleaned(botHostID, botID, workerID, dispatchID string, warnings []string) (WorkerSnapshot, []string, error) {
	markCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	now := d.now().UTC()
	if _, err := d.s.store.markBotDispatchCleaned(markCtx, dispatchID, now); err != nil {
		return WorkerSnapshot{}, nil, err
	}
	_, snap, err := d.getScoped(markCtx, botHostID, botID, workerID)
	return snap, warnings, err
}

// removeWorkerSession stops and removes one worker session without touching
// its worktree or branch. Missing sessions are treated as already removed.
func (d *botDispatchService) removeWorkerSession(rec BotDispatch) error {
	opCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := d.callHost(opCtx, rec.TargetHostID, protocol.MethodWorkerStop,
		protocol.WorkerStopParams{SessionID: rec.SessionID}, nil, 30*time.Second); err != nil {
		if rpcErrorCode(err) != protocol.ErrSessionNotFound {
			return err
		}
	}
	var removed protocol.RemoveSessionResult
	if err := d.callHost(opCtx, rec.TargetHostID, protocol.MethodSessionRemove,
		protocol.SessionIDParams{SessionID: rec.SessionID}, &removed, 30*time.Second); err != nil {
		if rpcErrorCode(err) != protocol.ErrSessionNotFound {
			return err
		}
	}
	return nil
}

func workerAutoCleanEligible(rec BotDispatch, now time.Time) bool {
	if rec.CleanedAt != nil || normalizeWorkerPlacement(rec.Placement) != workerPlacementNew {
		return false
	}
	switch rec.Status {
	case botDispatchCompleted, botDispatchFailed, botDispatchStopped:
	default:
		return false
	}
	if rec.WorktreeID == "" {
		return false
	}
	ended := rec.UpdatedAt
	if rec.EndedAt != nil && !rec.EndedAt.IsZero() && rec.EndedAt.UnixMilli() != 0 {
		ended = *rec.EndedAt
	}
	if ended.IsZero() {
		ended = rec.CreatedAt
	}
	return !ended.After(now.Add(-workerAutoCleanGrace))
}

// autoCleanWorkers sweeps settled worker-created worktrees whose 24-hour grace
// period ended. The host verifies the branch is merged, the checkout is clean,
// and no live session uses it before removing anything.
func (d *botDispatchService) autoCleanWorkers(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	cutoff := d.now().UTC().Add(-workerAutoCleanGrace)
	records, err := d.s.store.listAutoCleanBotDispatches(ctx, cutoff, 25)
	if err != nil || len(records) == 0 {
		return
	}
	offline := make(map[string]bool)
	for _, rec := range records {
		if ctx.Err() != nil {
			return
		}
		if offline[rec.TargetHostID] {
			continue
		}
		if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
			offline[rec.TargetHostID] = true
			continue
		}
		d.autoCleanWorker(ctx, rec)
	}
}

func (d *botDispatchService) autoCleanWorker(ctx context.Context, candidate BotDispatch) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, err := d.s.store.getBotDispatch(ctx, candidate.ID)
	if err != nil {
		return
	}
	if !workerAutoCleanEligible(rec, d.now().UTC()) {
		return
	}
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	var result protocol.RemoveWorktreeResult
	err = d.callHost(opCtx, rec.TargetHostID, protocol.MethodWorktreeRemove,
		protocol.WorktreeRemoveParams{
			WorktreeID: rec.WorktreeID, DeleteBranch: true, RemoveSessions: true,
			RequireMergedAndClean: true,
		}, &result, 60*time.Second)
	if err != nil {
		switch rpcErrorCode(err) {
		case protocol.ErrWorktreeNotMerged, protocol.ErrWorktreeDirty, protocol.ErrWorktreeInUse,
			protocol.ErrWorktreeNotFound, protocol.ErrWorktreeNotReady, protocol.ErrWorktreeLocked,
			protocol.ErrWorktreeHasSessions, protocol.ErrWorktreePrimary, protocol.ErrInvalidRequest:
			d.s.logger.Debug("worker auto-clean skipped",
				"worker", rec.ID, "reason", rpcErrorCode(err))
		case protocol.ErrHostOffline, protocol.ErrHostTimeout, protocol.ErrAPIOffline:
			d.s.logger.Debug("worker auto-clean host unavailable",
				"worker", rec.ID, "reason", rpcErrorCode(err))
		default:
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				d.s.logger.Debug("worker auto-clean timed out", "worker", rec.ID, "error", err.Error())
				return
			}
			d.s.logger.Warn("worker auto-clean failed", "worker", rec.ID, "error", err.Error())
		}
		return
	}
	if result.BranchDeleteError != "" {
		d.s.logger.Warn("worker auto-clean: branch was not deleted",
			"worker", rec.ID, "branch", rec.Branch, "error", result.BranchDeleteError)
	}
	now := d.now().UTC()
	markCtx, markCancel := context.WithTimeout(context.Background(), 15*time.Second)
	cleaned, markErr := d.s.store.markBotDispatchAutoCleaned(markCtx, rec.ID, now)
	markCancel()
	if markErr != nil {
		d.s.logger.Warn("worker auto-clean: mark cleaned failed", "worker", rec.ID, "error", markErr)
		return
	}
	if cleaned {
		d.s.logger.Info("worker auto-cleaned",
			"worker", rec.ID, "worktree", rec.WorktreeID, "branch", rec.Branch)
	}
}

func (d *botDispatchService) cleanupBot(ctx context.Context, botHostID, botID string) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	active, err := d.s.store.listActiveBotDispatches(ctx)
	if err == nil {
		for _, rec := range active {
			if rec.BotHostID != botHostID || rec.BotID != botID || rec.SessionID == "" {
				continue
			}
			stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = d.callHost(stopCtx, rec.TargetHostID, protocol.MethodWorkerStop,
				protocol.WorkerStopParams{SessionID: rec.SessionID}, nil, 5*time.Second)
			cancel()
		}
	}
	_ = d.s.store.deleteBotDispatchData(context.Background(), botHostID, botID, d.now().UTC())
}

func (d *botDispatchService) cleanupHost(ctx context.Context, hostID string) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	active, err := d.s.store.listActiveBotDispatches(ctx)
	if err == nil {
		for _, rec := range active {
			if rec.BotHostID != hostID || rec.SessionID == "" {
				continue
			}
			stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = d.callHost(stopCtx, rec.TargetHostID, protocol.MethodWorkerStop,
				protocol.WorkerStopParams{SessionID: rec.SessionID}, nil, 5*time.Second)
			cancel()
		}
	}
	_ = d.s.store.deleteBotDispatchDataForHost(context.Background(), hostID, d.now().UTC())
}

func (d *botDispatchService) repoList(ctx context.Context) ([]BotRepoHost, error) {
	hosts, err := d.s.hosts.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]BotRepoHost, 0, len(hosts))
	for _, host := range hosts {
		if host.Revoked {
			continue
		}
		entry := BotRepoHost{HostID: host.ID, Host: host.Name, Online: host.Online, Repos: []protocol.RepoSnapshot{}}
		if !host.Online {
			entry.Error = "host is offline"
			out = append(out, entry)
			continue
		}
		var result protocol.RepoListResult
		if err := d.callHost(ctx, host.ID, protocol.MethodRepoList, struct{}{}, &result, 15*time.Second); err != nil {
			entry.Error = err.Error()
		} else if result.Repositories != nil {
			entry.Repos = result.Repositories
		}
		out = append(out, entry)
	}
	return out, nil
}

// pollActiveWorkers reconciles active dispatches against their worker sessions.
func (d *botDispatchService) pollActiveWorkers(ctx context.Context) {
	records, err := d.s.store.listActiveBotDispatches(ctx)
	if err != nil || len(records) == 0 {
		return
	}
	for _, rec := range records {
		if ctx.Err() != nil {
			return
		}
		if rec.Status == botDispatchStarting {
			continue
		}
		d.pollWorker(ctx, rec)
	}
}

func (d *botDispatchService) pollWorker(ctx context.Context, rec BotDispatch) {
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return
	}
	var snap protocol.SessionSnapshot
	if err := d.callHost(ctx, rec.TargetHostID, protocol.MethodSessionGet,
		protocol.SessionIDParams{SessionID: rec.SessionID}, &snap, 10*time.Second); err != nil {
		if rpcErrorCode(err) == protocol.ErrSessionNotFound {
			d.failWorker(context.Background(), rec, "worker session was removed", "", true)
		} else if ctx.Err() == nil {
			d.s.logger.Debug("worker poll: session unavailable",
				"worker", rec.ID, "error", err.Error())
		}
		return
	}
	var history protocol.SessionChatHistoryResult
	if err := d.callHost(ctx, rec.TargetHostID, protocol.MethodSessionChatHistory,
		protocol.SessionChatHistoryParams{SessionID: rec.SessionID, Limit: 500}, &history, 15*time.Second); err != nil {
		if rpcErrorCode(err) == protocol.ErrSessionNotFound || rpcErrorCode(err) == protocol.ErrNotChatSession {
			d.failWorker(context.Background(), rec, "worker transcript is no longer available", "", true)
		}
		return
	}
	turn, turnFound := findWorkerTurn(history.Turns, rec.TurnID)
	terminalSession := snap.State == "exited" || snap.State == "failed" || snap.State == "unavailable"
	if turnFound {
		switch turn.State {
		case "completed":
			report := d.workerReport(ctx, rec, &history)
			if message, providerFailed := providerErrorReply(report); providerFailed {
				d.failWorker(context.Background(), rec, message, "", true)
				return
			}
			d.completeWorker(context.Background(), rec, report)
			return
		case "failed":
			report := d.workerReport(ctx, rec, &history)
			message := strings.TrimSpace(turn.ErrorMessage)
			if message == "" {
				message = strings.TrimSpace(turn.ErrorCode)
			}
			if message == "" {
				message = "the worker turn failed"
			}
			d.failWorker(context.Background(), rec, message, report, true)
			return
		case "cancelled":
			report := d.workerReport(ctx, rec, &history)
			d.failWorker(context.Background(), rec, "the worker was stopped before finishing", report, true)
			return
		case "waiting_input":
			d.observeWorkerWaiting(context.Background(), rec, &history, snap)
			return
		}
	}
	if snap.Activity.State == "waiting" {
		d.observeWorkerWaiting(context.Background(), rec, &history, snap)
		return
	}
	if terminalSession {
		if turnFound {
			// An active-looking turn in a terminal session will not advance.
			d.failWorker(context.Background(), rec, "the worker session ended before the turn finished", "", true)
			return
		}
		message := "the worker session ended unexpectedly"
		if snap.Error != nil && snap.Error.Message != "" {
			message = snap.Error.Message
		}
		d.failWorker(context.Background(), rec, message, "", true)
		return
	}
	if rec.Status == botDispatchWaiting {
		d.reconcileResolvedWorkerRequest(context.Background(), rec, &history, "you")
		now := d.now().UTC()
		_ = d.s.store.markBotDispatchActive(context.Background(), rec.ID, now)
		_ = d.s.store.dropPendingBotMailForDispatch(context.Background(), rec.ID, "worker resumed", now)
		d.markWorkerGroupChanged(context.Background(), rec.ID)
	}
}

func findWorkerTurn(turns []protocol.ChatTurnSnapshot, turnID string) (protocol.ChatTurnSnapshot, bool) {
	for _, turn := range turns {
		if turn.TurnID == turnID {
			return turn, true
		}
	}
	return protocol.ChatTurnSnapshot{}, false
}

func waitingReason(history protocol.SessionChatHistoryResult, turnID string, snap protocol.SessionSnapshot) string {
	for _, request := range history.Requests {
		if request.State != "pending" {
			continue
		}
		if request.TurnID != "" && request.TurnID != turnID {
			continue
		}
		if request.Kind == "question" {
			return "question"
		}
		if request.Kind == "permission" {
			return "permission"
		}
	}
	if snap.Activity.AttentionKind != nil && *snap.Activity.AttentionKind != "" {
		return *snap.Activity.AttentionKind
	}
	return "input"
}

func (d *botDispatchService) workerReport(ctx context.Context, rec BotDispatch, history *protocol.SessionChatHistoryResult) string {
	type messagePart struct {
		ordinal int64
		text    string
	}
	parts := make(map[int64]string)
	collect := func(items []protocol.ChatItemSnapshot) {
		for _, item := range items {
			if item.TurnID != rec.TurnID || item.AgentID != "" || item.Kind != "message.completed" {
				continue
			}
			var payload struct {
				Text string `json:"text"`
			}
			if json.Unmarshal(item.Payload, &payload) != nil {
				continue
			}
			text := strings.TrimSpace(payload.Text)
			if text != "" {
				parts[item.Ordinal] = text
			}
		}
	}
	collect(history.Items)
	hasMore := history.HasMore
	items := history.Items
	for page := 0; page < 4 && len(parts) == 0 && hasMore && len(items) > 0; page++ {
		var older protocol.SessionChatHistoryResult
		if err := d.callHost(ctx, rec.TargetHostID, protocol.MethodSessionChatHistory,
			protocol.SessionChatHistoryParams{
				SessionID: rec.SessionID, BeforeOrdinal: items[0].Ordinal, Limit: 500,
			}, &older, 15*time.Second); err != nil {
			break
		}
		collect(older.Items)
		hasMore = older.HasMore
		items = older.Items
	}
	if len(parts) == 0 {
		return ""
	}
	ordered := make([]messagePart, 0, len(parts))
	for ordinal, text := range parts {
		ordered = append(ordered, messagePart{ordinal: ordinal, text: text})
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].ordinal < ordered[j].ordinal })
	texts := make([]string, 0, len(ordered))
	for _, part := range ordered {
		texts = append(texts, part.text)
	}
	return limitUTF8(strings.Join(texts, "\n\n"), maxWorkerReport)
}

func limitUTF8(value string, max int) string {
	if len(value) <= max {
		return value
	}
	cut := value[:max]
	for len(cut) > 0 && !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return cut + "\n\n[report truncated]"
}

func (d *botDispatchService) completeWorker(ctx context.Context, rec BotDispatch, report string) {
	stats := d.workerStats(ctx, rec)
	now := d.now().UTC()
	ok, err := d.s.store.finishBotDispatch(ctx, rec.ID, botDispatchCompleted, report, "", now)
	if err != nil || !ok {
		return
	}
	rec.Status = botDispatchCompleted
	rec.Report = report
	rec.Error = ""
	rec.EndedAt = &now
	rec.FilesChanged, rec.Additions, rec.Deletions = stats.files, stats.additions, stats.deletions
	if stats.files > 0 || stats.additions > 0 || stats.deletions > 0 {
		_ = d.s.store.setBotDispatchStats(ctx, rec.ID, stats.files, stats.additions, stats.deletions)
	}
	_ = d.s.store.dropPendingBotMailForDispatch(ctx, rec.ID, "worker finished", now)
	d.markWorkerGroupChanged(ctx, rec.ID)
	d.enqueueMail(ctx, rec, "worker_completed", d.mailBody(rec, "worker_completed", report, "", ""))
	d.stopCompletedSession(ctx, rec)
}

func (d *botDispatchService) failWorker(ctx context.Context, rec BotDispatch, message, report string, notify bool) {
	if friendly, ok := providerErrorReply(message); ok {
		message = friendly
	}
	now := d.now().UTC()
	ok, err := d.s.store.finishBotDispatch(ctx, rec.ID, botDispatchFailed, report, message, now)
	if err != nil || !ok {
		return
	}
	rec.Status = botDispatchFailed
	rec.Report = report
	rec.Error = message
	rec.EndedAt = &now
	_ = d.s.store.dropPendingBotMailForDispatch(ctx, rec.ID, "worker finished", now)
	d.markWorkerGroupChanged(ctx, rec.ID)
	if notify {
		d.enqueueMail(ctx, rec, "worker_failed", d.mailBody(rec, "worker_failed", report, message, ""))
	}
	d.stopCompletedSession(ctx, rec)
}

func (d *botDispatchService) markWorkerWaiting(ctx context.Context, rec BotDispatch, reason, pendingJSON string, pending *WorkerPendingRequest) {
	now := d.now().UTC()
	sameEpisode := rec.Status == botDispatchWaiting && rec.WaitReason == reason && rec.PendingRequest == pendingJSON
	if sameEpisode && rec.WaitNotified {
		return
	}
	// The conditional update confirms the dispatch is still active, so a
	// concurrent Bot delete or Stop cannot leave a waiting mail behind.
	updated, err := d.s.store.markBotDispatchWaiting(ctx, rec.ID, reason, pendingJSON, now)
	if err != nil || !updated {
		return
	}
	d.markWorkerGroupChanged(ctx, rec.ID)
	// person-only prompts never go to the Bot coordinator; the human card is
	// the only surface.
	if pending != nil && pending.PersonOnly {
		_ = d.s.store.markBotDispatchWaitNotified(ctx, rec.ID, now)
		return
	}
	_ = d.s.store.dropPendingBotMailForDispatch(ctx, rec.ID, "worker request changed", now)
	body := d.mailBodyWithPending(ctx, rec, "worker_waiting", "", "", reason, pending)
	if err := d.s.store.insertBotMail(ctx, BotMail{
		ID: "mail_" + randomHex(16), DispatchID: rec.ID, BotHostID: rec.BotHostID,
		BotID: rec.BotID, ChatID: rec.BotChatID, Kind: "worker_waiting",
		Body: body, State: botMailPending, CreatedAt: now,
	}); err != nil {
		return
	}
	_ = d.s.store.markBotDispatchWaitNotified(ctx, rec.ID, now)
}

func (d *botDispatchService) stopCompletedSession(ctx context.Context, rec BotDispatch) {
	if rec.SessionID == "" {
		return
	}
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return
	}
	stopCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = d.callHost(stopCtx, rec.TargetHostID, protocol.MethodWorkerStop,
		protocol.WorkerStopParams{SessionID: rec.SessionID}, nil, 15*time.Second)
}

func (d *botDispatchService) enqueueMail(ctx context.Context, rec BotDispatch, kind, body string) {
	if strings.TrimSpace(body) == "" {
		return
	}
	if err := d.s.store.insertBotMail(ctx, BotMail{
		ID: "mail_" + randomHex(16), DispatchID: rec.ID, BotHostID: rec.BotHostID,
		BotID: rec.BotID, ChatID: rec.BotChatID, Kind: kind, Body: body,
		State: botMailPending, CreatedAt: d.now().UTC(),
	}); err != nil {
		d.s.logger.Error("worker mail could not be stored", "worker", rec.ID, "error", err)
	}
}

func (d *botDispatchService) mailBody(rec BotDispatch, kind, report, errText, waitReason string) string {
	var b strings.Builder
	switch kind {
	case "worker_completed":
		fmt.Fprintf(&b, "[Worker report]\nWorker: %s — %s\n", rec.ID, rec.Title)
		fmt.Fprintf(&b, "Repo: %s/%s · branch %s\n", rec.TargetHostID, rec.RepoName, nonEmpty(rec.Branch, "?"))
		fmt.Fprintf(&b, "Worktree: %s\nStatus: completed\n", nonEmpty(rec.WorktreePath, "?"))
		if rec.EndedAt != nil {
			fmt.Fprintf(&b, "Duration: %s\n", formatWorkerDuration(rec.EndedAt.Sub(rec.CreatedAt)))
		}
		if rec.FilesChanged > 0 || rec.Additions > 0 || rec.Deletions > 0 {
			fmt.Fprintf(&b, "Changes: %d files +%d -%d\n", rec.FilesChanged, rec.Additions, rec.Deletions)
		}
		b.WriteString("\n")
		if strings.TrimSpace(report) == "" {
			b.WriteString("(The worker finished without a final message.)\n")
		} else {
			b.WriteString(strings.TrimSpace(report))
			b.WriteString("\n")
		}
	case "worker_failed":
		fmt.Fprintf(&b, "[Worker report]\nWorker: %s — %s\n", rec.ID, rec.Title)
		fmt.Fprintf(&b, "Repo: %s/%s · branch %s\n", rec.TargetHostID, rec.RepoName, nonEmpty(rec.Branch, "?"))
		fmt.Fprintf(&b, "Worktree: %s\nStatus: failed\n", nonEmpty(rec.WorktreePath, "?"))
		fmt.Fprintf(&b, "Error: %s\n\n", nonEmpty(errText, "the worker failed"))
		if strings.TrimSpace(report) != "" {
			b.WriteString(strings.TrimSpace(report))
			b.WriteString("\n")
		}
	case "worker_waiting":
		fmt.Fprintf(&b, "[Worker needs input]\nWorker: %s — %s\n", rec.ID, rec.Title)
		fmt.Fprintf(&b, "Repo: %s/%s · branch %s\n", rec.TargetHostID, rec.RepoName, nonEmpty(rec.Branch, "?"))
		fmt.Fprintf(&b, "Worktree: %s\nStatus: waiting (%s)\n\n", nonEmpty(rec.WorktreePath, "?"), nonEmpty(waitReason, "input"))
		b.WriteString("The worker is paused until a person responds in its session. Tell the person which worker needs attention; do not poll in a loop.\n")
	}
	fmt.Fprintf(&b, "\nUse `$ICODE_CLI_COMMAND worker read %s` for details, `$ICODE_CLI_COMMAND worker send %s --prompt \"...\"` to follow up, or `$ICODE_CLI_COMMAND worker stop %s` to stop it.\n", rec.ID, rec.ID, rec.ID)
	return b.String()
}

func nonEmpty(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return value
}

func (d *botDispatchService) deliverPendingMail(ctx context.Context) {
	mails, err := d.s.store.listPendingBotMail(ctx, 50)
	if err != nil || len(mails) == 0 {
		return
	}
	blockedChats := make(map[string]bool)
	for _, mail := range mails {
		if ctx.Err() != nil {
			return
		}
		chatKey := mail.BotHostID + "\x00" + mail.BotID + "\x00" + mail.ChatID
		if blockedChats[chatKey] {
			continue
		}
		if _, ok := d.s.hosts.Connection(mail.BotHostID); !ok {
			blockedChats[chatKey] = true
			continue
		}
		if link, linked, linkErr := d.s.store.getBotGroupWorkerLink(ctx, mail.DispatchID); linkErr == nil && linked {
			if mail.Kind == "worker_waiting" {
				if rec, recErr := d.s.store.getBotDispatch(ctx, mail.DispatchID); recErr == nil && rec.Status != botDispatchWaiting {
					_ = d.s.store.markBotMailDropped(context.Background(), mail.ID, "worker is no longer waiting", d.now().UTC())
					blockedChats[chatKey] = true
					continue
				}
			}
			turnID, err := d.s.groups.enqueueWorkerReportTurn(ctx, link)
			if err != nil {
				if errors.Is(err, errGroupWorkerGone) {
					_ = d.s.store.markBotMailDropped(context.Background(), mail.ID, err.Error(), d.now().UTC())
				} else {
					d.s.logger.Debug("worker group report could not be queued", "mail", mail.ID, "error", err.Error())
				}
				blockedChats[chatKey] = true
				continue
			}
			_ = d.s.store.markBotMailDelivered(context.Background(), mail.ID, turnID, d.now().UTC())
			blockedChats[chatKey] = true
			continue
		}
		origin := "worker"
		if mail.Kind == "worker_waiting" || mail.Kind == "worker_request" {
			origin = "worker_request"
		}
		var result protocol.BotWakeResult
		err := d.callHost(ctx, mail.BotHostID, protocol.MethodBotWake, protocol.BotWakeParams{
			BotID: mail.BotID, ChatID: mail.ChatID, Text: mail.Body,
			Origin: origin, OriginRef: mail.DispatchID,
		}, &result, 30*time.Second)
		now := d.now().UTC()
		if err != nil {
			code := rpcErrorCode(err)
			if code == protocol.ErrBotNotFound || code == protocol.ErrSessionNotFound || code == protocol.ErrForbidden {
				_ = d.s.store.markBotMailDropped(context.Background(), mail.ID, "bot chat is no longer available", now)
			} else {
				d.s.logger.Debug("worker mail wake deferred", "mail", mail.ID, "error", err.Error())
			}
			blockedChats[chatKey] = true
			continue
		}
		if result.Delivered {
			_ = d.s.store.markBotMailDelivered(context.Background(), mail.ID, result.TurnID, now)
			blockedChats[chatKey] = true
			continue
		}
		if result.Reason == "missing" {
			_ = d.s.store.markBotMailDropped(context.Background(), mail.ID, "bot chat no longer exists", now)
		}
		blockedChats[chatKey] = true
	}
}
