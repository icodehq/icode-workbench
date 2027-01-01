package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/botavatar"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	groupMaxNameRunes  = 120
	groupMaxPostBytes  = 64 << 10
	groupMaxReplyBytes = 128 << 10
)

// groupEventHub fans coalesced group change notifications out to WebSocket
// subscribers. Frames are flushed once per service tick.
type groupEventHub struct {
	mu          sync.Mutex
	subs        map[chan []byte]struct{}
	dirtyAll    bool
	dirtyGroups map[string]struct{}
}

func newGroupEventHub() *groupEventHub {
	return &groupEventHub{subs: make(map[chan []byte]struct{}), dirtyGroups: make(map[string]struct{})}
}

func (h *groupEventHub) subscribe(buffer int) (<-chan []byte, func()) {
	if buffer <= 0 {
		buffer = 64
	}
	ch := make(chan []byte, buffer)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	unsubscribe := func() {
		h.mu.Lock()
		if _, ok := h.subs[ch]; ok {
			delete(h.subs, ch)
			close(ch)
		}
		h.mu.Unlock()
	}
	return ch, unsubscribe
}

func (h *groupEventHub) markAll() {
	h.mu.Lock()
	h.dirtyAll = true
	h.mu.Unlock()
}

func (h *groupEventHub) markGroup(groupID string) {
	if groupID == "" {
		return
	}
	h.mu.Lock()
	h.dirtyGroups[groupID] = struct{}{}
	h.mu.Unlock()
}

func (h *groupEventHub) flush() {
	h.mu.Lock()
	if !h.dirtyAll && len(h.dirtyGroups) == 0 {
		h.mu.Unlock()
		return
	}
	frames := make([][]byte, 0, 1+len(h.dirtyGroups))
	if h.dirtyAll {
		frames = append(frames, []byte(`{"type":"groups.changed"}`))
	}
	ids := make([]string, 0, len(h.dirtyGroups))
	for id := range h.dirtyGroups {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		payload, err := json.Marshal(map[string]any{"type": "group.changed", "groupId": id})
		if err == nil {
			frames = append(frames, payload)
		}
	}
	subs := make([]chan []byte, 0, len(h.subs))
	for ch := range h.subs {
		subs = append(subs, ch)
	}
	h.dirtyAll = false
	h.dirtyGroups = make(map[string]struct{})
	h.mu.Unlock()
	for _, frame := range frames {
		for _, ch := range subs {
			select {
			case ch <- frame:
			default:
			}
		}
	}
}

type botGroupService struct {
	s        *Server
	interval time.Duration
	now      func() time.Time
	hub      *groupEventHub

	opMu   sync.Mutex
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
	once   sync.Once

	// streaming holds the latest live partial assistant text per active turn.
	// It is intentionally in-memory: a restart re-derives it on the next poll.
	streaming map[string]string
}

func newBotGroupService(s *Server, interval time.Duration) *botGroupService {
	if interval <= 0 {
		interval = 500 * time.Millisecond
	}
	return &botGroupService{
		s: s, interval: interval, now: s.opts.Now, hub: newGroupEventHub(),
		done: make(chan struct{}), streaming: make(map[string]string),
	}
}

func (g *botGroupService) Start() {
	if g.cancel != nil {
		return
	}
	g.ctx, g.cancel = context.WithCancel(context.Background())
	go g.run()
}

func (g *botGroupService) Stop() {
	g.once.Do(func() {
		if g.cancel != nil {
			g.cancel()
		}
		if g.ctx != nil {
			<-g.done
		} else {
			close(g.done)
		}
	})
}

func (g *botGroupService) run() {
	defer close(g.done)
	if err := g.recover(); err != nil {
		g.s.logger.Warn("group recovery failed", "error", err)
	}
	g.runTick(g.ctx)
	ticker := time.NewTicker(g.interval)
	defer ticker.Stop()
	for {
		select {
		case <-g.ctx.Done():
			return
		case <-ticker.C:
			g.runTick(g.ctx)
		}
	}
}

func (g *botGroupService) runTick(ctx context.Context) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	g.tickLocked(ctx)
}

func (g *botGroupService) tickLocked(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	g.retryCleanupsLocked(ctx)
	g.pollActiveTurnsLocked(ctx)
	g.deliverQueuedTurnsLocked(ctx)
	g.hub.flush()
}

func (g *botGroupService) recover() error {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	_, err := g.s.store.db.ExecContext(context.Background(), `UPDATE bot_group_turns
SET status = 'queued', updated_at = ? WHERE status = 'delivering'`, ms(g.now().UTC()))
	return err
}

func (g *botGroupService) callHost(ctx context.Context, hostID, method string, params, result any, timeout time.Duration) error {
	conn, ok := g.s.hosts.Connection(hostID)
	if !ok {
		return protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	return conn.Call(callCtx, method, params, result)
}

func (g *botGroupService) hostMap(ctx context.Context) map[string]HostInfo {
	out := make(map[string]HostInfo)
	hosts, err := g.s.hosts.List(ctx)
	if err != nil {
		return out
	}
	for _, host := range hosts {
		out[host.ID] = host
	}
	return out
}

func hostNameOf(hosts map[string]HostInfo, hostID string) string {
	if host, ok := hosts[hostID]; ok && strings.TrimSpace(host.Name) != "" {
		return host.Name
	}
	return hostID
}

func hostOnlineOf(hosts map[string]HostInfo, hostID string) bool {
	host, ok := hosts[hostID]
	return ok && host.Online
}

func (g *botGroupService) requireGroup(ctx context.Context, groupID string) (BotGroup, error) {
	group, err := g.s.store.getBotGroup(ctx, groupID)
	if errors.Is(err, ErrNotFound) {
		return BotGroup{}, protocol.Errorf(protocol.ErrGroupNotFound, "group not found")
	}
	return group, err
}

func (g *botGroupService) grantGroupProvider(ctx context.Context, hostID, botID string) (protocol.BotSnapshot, error) {
	conn, ok := g.s.hosts.Connection(hostID)
	if !ok {
		return protocol.BotSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "host is offline")
	}
	var bot protocol.BotSnapshot
	if err := g.callHost(ctx, hostID, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: botID}, &bot, 15*time.Second); err != nil {
		return protocol.BotSnapshot{}, err
	}
	if bot.ProviderID != "" {
		if _, err := g.s.providers.Get(ctx, bot.ProviderID); err != nil {
			return protocol.BotSnapshot{}, protocol.Errorf(protocol.ErrProviderResolve,
				"The provider this bot uses is no longer available. Re-add it in Settings → Providers.")
		}
		conn.Grant(bot.ProviderID)
	}
	return bot, nil
}

func (g *botGroupService) ensureMemberSeat(ctx context.Context, group BotGroup, member *BotGroupMember, resume bool) (protocol.SessionSnapshot, error) {
	if _, err := g.grantGroupProvider(ctx, member.BotHostID, member.BotID); err != nil {
		return protocol.SessionSnapshot{}, err
	}
	params := protocol.GroupMemberSessionParams{
		GroupID: group.ID, BotID: member.BotID, Title: groupSeatTitle(group.Name, member.Name),
		RoomName: group.Name, Resume: boolPtr(resume),
	}
	var seat protocol.SessionSnapshot
	if err := g.callHost(ctx, member.BotHostID, protocol.MethodGroupMemberSession, params, &seat, 120*time.Second); err != nil {
		return protocol.SessionSnapshot{}, err
	}
	if seat.ID != "" && seat.ID != member.SessionID {
		member.SessionID = seat.ID
		_ = g.s.store.updateBotGroupMemberSession(context.Background(), member.ID, seat.ID)
	}
	return seat, nil
}

func (g *botGroupService) closeMemberSeat(ctx context.Context, hostID, groupID, botID string, keepHistory bool) error {
	var result protocol.GroupMemberCloseResult
	return g.callHost(ctx, hostID, protocol.MethodGroupMemberClose,
		protocol.GroupMemberCloseParams{GroupID: groupID, BotID: botID, KeepHistory: keepHistory},
		&result, 30*time.Second)
}

func groupSeatTitle(roomName, memberName string) string {
	return roomName + " — " + memberName
}

func boolPtr(value bool) *bool { return &value }

func normalizeGroupName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" || utf8.RuneCountInString(name) > groupMaxNameRunes {
		return "", protocol.Errorf(protocol.ErrInvalidRequest, fmt.Sprintf("name must be 1-%d characters", groupMaxNameRunes))
	}
	return name, nil
}

func slugifyGroupName(value string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		keep := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if keep {
			b.WriteRune(r)
			lastDash = false
			continue
		}
		if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
		}
		lastDash = true
	}
	out := strings.Trim(b.String(), "-")
	if len(out) > 32 {
		out = strings.Trim(out[:32], "-")
	}
	if out == "" {
		return "room"
	}
	return out
}

type groupMemberInput struct {
	HostID string
	BotID  string
}

func validateGroupReplyMode(mode BotGroupReplyMode, memberBotIDs []string) (BotGroupReplyMode, error) {
	switch strings.TrimSpace(mode.Kind) {
	case groupReplyModeBot:
		botID := strings.TrimSpace(mode.BotID)
		if botID == "" {
			return BotGroupReplyMode{}, protocol.Errorf(protocol.ErrInvalidRequest, "replyMode.botId is required")
		}
		for _, candidate := range memberBotIDs {
			if candidate == botID {
				return BotGroupReplyMode{Kind: groupReplyModeBot, BotID: botID}, nil
			}
		}
		return BotGroupReplyMode{}, protocol.Errorf(protocol.ErrInvalidRequest,
			"replyMode.botId must be a current member of this group")
	case groupReplyModeAll:
		return BotGroupReplyMode{Kind: groupReplyModeAll}, nil
	case groupReplyModeMentions:
		return BotGroupReplyMode{Kind: groupReplyModeMentions}, nil
	default:
		return BotGroupReplyMode{}, protocol.Errorf(protocol.ErrInvalidRequest,
			"replyMode.kind must be one of bot, all, mentions")
	}
}

func activeMemberBotIDs(members []BotGroupMember) []string {
	out := make([]string, 0, len(members))
	for _, member := range members {
		out = append(out, member.BotID)
	}
	return out
}

// createGroup creates a room on hostID with optional initial members. When
// replyMode is omitted the first member becomes the default replier so older
// callers keep their previous "unaddressed posts reach someone" behavior.
func (g *botGroupService) createGroup(ctx context.Context, hostID, rawName string, inputs []groupMemberInput, replyMode *BotGroupReplyMode) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	name, err := normalizeGroupName(rawName)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	hosts := g.hostMap(ctx)
	roomHost, ok := hosts[hostID]
	if !ok {
		if _, getErr := g.s.hosts.Get(ctx, hostID); getErr != nil {
			return BotGroupSnapshot{}, getErr
		}
	}
	if !ok || !roomHost.Online {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "room host is offline")
	}
	seenTargets := make(map[string]bool)
	var targets []groupMemberInput
	for _, input := range inputs {
		midHost := strings.TrimSpace(input.HostID)
		botID := strings.TrimSpace(input.BotID)
		if midHost == "" || botID == "" {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "member hostId and botId are required")
		}
		key := midHost + "\x00" + botID
		if seenTargets[key] {
			continue
		}
		seenTargets[key] = true
		targets = append(targets, groupMemberInput{HostID: midHost, BotID: botID})
	}
	hasLocal := false
	seenNames := make(map[string]bool)
	type preparedMember struct {
		input  groupMemberInput
		bot    protocol.BotSnapshot
		member BotGroupMember
	}
	var prepared []preparedMember
	for _, target := range targets {
		if target.HostID == hostID {
			hasLocal = true
		}
		if !hostOnlineOf(hosts, target.HostID) {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "a member's host is offline")
		}
		var bot protocol.BotSnapshot
		if err := g.callHost(ctx, target.HostID, protocol.MethodBotGet,
			protocol.BotIDParams{BotID: target.BotID}, &bot, 15*time.Second); err != nil {
			return BotGroupSnapshot{}, err
		}
		key := strings.ToLower(strings.TrimSpace(bot.Name))
		if seenNames[key] {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupMemberConflict,
				fmt.Sprintf("a bot named %s is already in this room", strings.TrimSpace(bot.Name)))
		}
		seenNames[key] = true
		prepared = append(prepared, preparedMember{input: target, bot: bot})
	}
	if len(prepared) > 0 && !hasLocal {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupLastLocalMember,
			"A group needs at least one bot on this computer")
	}
	memberBotIDs := make([]string, 0, len(prepared))
	for _, entry := range prepared {
		memberBotIDs = append(memberBotIDs, entry.bot.ID)
	}
	resolvedReplyMode := BotGroupReplyMode{Kind: groupReplyModeMentions}
	if len(memberBotIDs) > 0 {
		resolvedReplyMode = BotGroupReplyMode{Kind: groupReplyModeBot, BotID: memberBotIDs[0]}
	}
	if replyMode != nil {
		resolvedReplyMode = *replyMode
	}
	resolvedReplyMode, err = validateGroupReplyMode(resolvedReplyMode, memberBotIDs)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	groupID := "grp_" + randomHex(12)
	baseFolder := "group-" + slugifyGroupName(name)
	var workspace protocol.GroupWorkspaceSnapshot
	var workspaceErr error
	for attempt := 0; attempt < 50; attempt++ {
		folder := baseFolder
		if attempt > 0 {
			folder = fmt.Sprintf("%s-%d", baseFolder, attempt+1)
		}
		workspaceErr = g.callHost(ctx, hostID, protocol.MethodGroupWorkspaceCreate,
			protocol.GroupWorkspaceCreateParams{GroupID: groupID, Name: name, Folder: folder}, &workspace, 30*time.Second)
		if workspaceErr == nil {
			break
		}
		code := rpcErrorCode(workspaceErr)
		if code == protocol.ErrBotConflict || code == protocol.ErrGroupConflict {
			continue
		}
		break
	}
	if workspaceErr != nil {
		return BotGroupSnapshot{}, workspaceErr
	}
	now := g.now().UTC()
	group := BotGroup{
		ID: groupID, HostID: hostID, Name: name, Folder: workspace.Folder,
		WorkspacePath: workspace.WorkspacePath, ReplyMode: resolvedReplyMode, Revision: 1,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := g.s.store.insertBotGroup(ctx, group); err != nil {
		_ = g.callHost(ctx, hostID, protocol.MethodGroupWorkspaceDelete,
			protocol.GroupWorkspaceDeleteParams{GroupID: groupID}, nil, 30*time.Second)
		return BotGroupSnapshot{}, err
	}
	rollback := func() {
		for _, entry := range prepared {
			if entry.member.ID == "" {
				continue
			}
			_ = g.closeMemberSeat(context.Background(), entry.member.BotHostID, groupID, entry.member.BotID, false)
		}
		_ = g.s.store.deleteBotGroup(context.Background(), groupID)
		_ = g.callHost(context.Background(), hostID, protocol.MethodGroupWorkspaceDelete,
			protocol.GroupWorkspaceDeleteParams{GroupID: groupID}, nil, 30*time.Second)
	}
	for index := range prepared {
		entry := &prepared[index]
		identity := botSnapshotAvatarIdentity(entry.bot)
		member := BotGroupMember{
			ID: "gmem_" + randomHex(12), GroupID: groupID,
			BotHostID: entry.input.HostID, BotID: entry.bot.ID,
			Name: strings.TrimSpace(entry.bot.Name), Role: strings.TrimSpace(entry.bot.Role),
			AvatarShape: entry.bot.AvatarShape, AvatarColor: entry.bot.AvatarColor,
			AvatarSprite: identity.Sprite, AvatarAccent: identity.Accent,
			JoinedAt: now,
		}
		if err := g.s.store.insertBotGroupMember(ctx, member); err != nil {
			rollback()
			return BotGroupSnapshot{}, err
		}
		entry.member = member
		seat, err := g.ensureMemberSeat(ctx, group, &member, false)
		if err != nil {
			rollback()
			return BotGroupSnapshot{}, err
		}
		entry.member.SessionID = seat.ID
	}
	snap, err := g.snapshotLocked(ctx, group, hosts)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(groupID)
	return snap, nil
}

// listSummaries returns sidebar summaries for rooms hosted on hostID.
func (g *botGroupService) listSummaries(ctx context.Context, hostID string) ([]BotGroupSummary, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	if _, err := g.s.hosts.Get(ctx, hostID); err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil, protocol.Errorf(protocol.ErrNotFound, "host not found")
		}
		return nil, err
	}
	groups, err := g.s.store.listBotGroupsByHost(ctx, hostID)
	if err != nil {
		return nil, err
	}
	hosts := g.hostMap(ctx)
	out := make([]BotGroupSummary, 0, len(groups))
	for _, group := range groups {
		summary, err := g.summaryLocked(ctx, group, hosts)
		if err != nil {
			return nil, err
		}
		out = append(out, summary)
	}
	return out, nil
}

func (g *botGroupService) summaryLocked(ctx context.Context, group BotGroup, hosts map[string]HostInfo) (BotGroupSummary, error) {
	members, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSummary{}, err
	}
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, group.ID)
	if err != nil {
		return BotGroupSummary{}, err
	}
	activeByMember := activeTurnsByMember(turns)
	workersByMember := g.activeWorkersByMember(ctx)
	hostOnline := hostOnlineOf(hosts, group.HostID)
	snapMembers := make([]BotGroupMemberSnapshot, 0, len(members))
	working, needs, local := 0, 0, 0
	for _, member := range members {
		if member.BotHostID == group.HostID {
			local++
		}
		memberHostOnline := hostOnlineOf(hosts, member.BotHostID)
		presence, activeTurnID := groupPresence(member, memberHostOnline, activeByMember[member.ID])
		workers := activeWorkersForMember(workersByMember, member)
		if presence == "idle" && memberHostOnline && len(workers) > 0 {
			presence = "working"
		}
		switch presence {
		case "working":
			working++
		case "needs":
			needs++
		}
		if presence == "offline" && !hostOnline {
			presence = "offline"
		}
		identity := memberAvatarIdentity(member)
		snapMembers = append(snapMembers, BotGroupMemberSnapshot{
			ID: member.ID, BotHostID: member.BotHostID, BotID: member.BotID,
			Name: member.Name, Role: member.Role, AvatarShape: member.AvatarShape,
			AvatarColor: member.AvatarColor, AvatarSprite: identity.Sprite,
			AvatarAccent: identity.Accent, SessionID: member.SessionID,
			StoppedThroughSeq: member.StoppedThroughSeq,
			HostName:          hostNameOf(hosts, member.BotHostID), HostOnline: memberHostOnline,
			Presence: presence, ActiveTurnID: activeTurnID, ActiveWorkers: workers,
			JoinedAt: member.JoinedAt,
		})
	}
	return BotGroupSummary{
		ID: group.ID, Name: group.Name, HostID: group.HostID,
		HostName: hostNameOf(hosts, group.HostID), HostOnline: hostOnline,
		Folder: group.Folder, WorkspacePath: group.WorkspacePath, Stopped: group.Stopped,
		ReplyMode: group.ReplyMode, Revision: group.Revision, LocalMemberCount: local, Members: snapMembers,
		WorkingCount: working, NeedsYouCount: needs,
		CreatedAt: group.CreatedAt, UpdatedAt: group.UpdatedAt,
	}, nil
}

func (g *botGroupService) snapshot(ctx context.Context, groupID string) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	return g.snapshotLocked(ctx, group, g.hostMap(ctx))
}

func (g *botGroupService) snapshotLocked(ctx context.Context, group BotGroup, hosts map[string]HostInfo) (BotGroupSnapshot, error) {
	allMembers, err := g.s.store.listBotGroupMembers(ctx, group.ID, true)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	activeMembers := make([]BotGroupMember, 0, len(allMembers))
	memberByID := make(map[string]BotGroupMember, len(allMembers))
	for _, member := range allMembers {
		memberByID[member.ID] = member
		if member.RemovedAt == nil {
			activeMembers = append(activeMembers, member)
		}
	}
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	activeByMember := activeTurnsByMember(turns)
	workersByMember := g.activeWorkersByMember(ctx)
	workersByTurn := g.turnWorkersByTurn(ctx, group.ID)
	hostOnline := hostOnlineOf(hosts, group.HostID)
	membersOut := make([]BotGroupMemberSnapshot, 0, len(activeMembers))
	localCount := 0
	for _, member := range activeMembers {
		if member.BotHostID == group.HostID {
			localCount++
		}
		memberHostOnline := hostOnlineOf(hosts, member.BotHostID)
		presence, activeTurnID := groupPresence(member, memberHostOnline, activeByMember[member.ID])
		workers := activeWorkersForMember(workersByMember, member)
		if presence == "idle" && memberHostOnline && len(workers) > 0 {
			presence = "working"
		}
		identity := memberAvatarIdentity(member)
		membersOut = append(membersOut, BotGroupMemberSnapshot{
			ID: member.ID, BotHostID: member.BotHostID, BotID: member.BotID,
			Name: member.Name, Role: member.Role, AvatarShape: member.AvatarShape,
			AvatarColor: member.AvatarColor, AvatarSprite: identity.Sprite,
			AvatarAccent: identity.Accent, SessionID: member.SessionID,
			StoppedThroughSeq: member.StoppedThroughSeq,
			HostName:          hostNameOf(hosts, member.BotHostID), HostOnline: memberHostOnline,
			Presence: presence, ActiveTurnID: activeTurnID, ActiveWorkers: workers,
			JoinedAt: member.JoinedAt,
		})
	}
	posts, err := g.s.store.listBotGroupPosts(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	attachments, err := g.s.store.listBotGroupAttachmentsForGroup(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	attachmentsByPost := make(map[string][]BotGroupAttachment)
	for _, attachment := range attachments {
		if attachment.State != "sent" || attachment.PostID == "" {
			continue
		}
		attachmentsByPost[attachment.PostID] = append(attachmentsByPost[attachment.PostID], attachment)
	}
	receipts, err := g.s.store.listBotGroupReceipts(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	fileIndex, err := g.s.store.listBotGroupFileIndex(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	turnByID := make(map[string]BotGroupTurn, len(turns))
	for _, turn := range turns {
		turnByID[turn.ID] = turn
	}
	handoffTo := make(map[string][]string)
	for _, turn := range turns {
		if turn.ParentTurnID == "" {
			continue
		}
		name := memberByID[turn.MemberID].Name
		if name == "" {
			continue
		}
		existing := handoffTo[turn.ParentTurnID]
		seen := false
		for _, candidate := range existing {
			if candidate == name {
				seen = true
				break
			}
		}
		if !seen {
			handoffTo[turn.ParentTurnID] = append(existing, name)
		}
	}
	turnsByPost := make(map[string][]BotGroupTurn)
	for _, turn := range turns {
		turnsByPost[turn.PostID] = append(turnsByPost[turn.PostID], turn)
	}
	for postID := range turnsByPost {
		sort.SliceStable(turnsByPost[postID], func(i, j int) bool {
			left, right := turnsByPost[postID][i], turnsByPost[postID][j]
			if left.QueueSeq != right.QueueSeq {
				return left.QueueSeq < right.QueueSeq
			}
			if !left.CreatedAt.Equal(right.CreatedAt) {
				return left.CreatedAt.Before(right.CreatedAt)
			}
			return left.ID < right.ID
		})
	}
	receiptsByPost := make(map[string][]BotGroupReceipt)
	for _, receipt := range receipts {
		receiptsByPost[receipt.PostID] = append(receiptsByPost[receipt.PostID], receipt)
	}
	pending := make([]BotGroupPendingRequestSnapshot, 0)
	postsOut := make([]BotGroupPostSnapshot, 0, len(posts))
	for _, post := range posts {
		postTurns := make([]BotGroupTurnSnapshot, 0, len(turnsByPost[post.ID]))
		for _, turn := range turnsByPost[post.ID] {
			member := memberByID[turn.MemberID]
			parentName := ""
			if turn.ParentTurnID != "" {
				if parent, ok := turnByID[turn.ParentTurnID]; ok {
					parentName = memberByID[parent.MemberID].Name
				}
			}
			pendingRequest := decodeWorkerPendingRequest(turn.PendingRequest)
			if pendingRequest != nil && turn.Status == groupTurnWaiting {
				pending = append(pending, BotGroupPendingRequestSnapshot{
					TurnID: turn.ID, PostID: post.ID, MemberID: turn.MemberID,
					MemberName: member.Name, SessionID: turnSessionID(turn, member),
					Request: pendingRequest, CreatedAt: turn.CreatedAt,
				})
			}
			streamingText := ""
			if turn.Status == groupTurnRunning || turn.Status == groupTurnDelivering {
				streamingText = g.streaming[turn.ID]
			}
			turnIdentity := memberAvatarIdentity(member)
			sessionID := turnSessionID(turn, member)
			paused := turn.Status == groupTurnQueued &&
				(group.Stopped || (member.StoppedThroughSeq > 0 && member.StoppedThroughSeq >= post.Seq))
			postTurns = append(postTurns, BotGroupTurnSnapshot{
				ID: turn.ID, PostID: post.ID, GroupID: turn.GroupID,
				MemberID: turn.MemberID, MemberName: member.Name, MemberRole: member.Role,
				AvatarShape: member.AvatarShape, AvatarColor: member.AvatarColor,
				AvatarSprite: turnIdentity.Sprite, AvatarAccent: turnIdentity.Accent,
				ParentTurnID: turn.ParentTurnID, ParentMemberName: parentName,
				Handoff: turn.ParentTurnID != "", Depth: turn.Depth, Attempt: turn.Attempt,
				Status: turn.Status, TriggerKind: turn.TriggerKind,
				DispatchID: turn.DispatchID, Workers: workersByTurn[turn.ID],
				SessionID: sessionID, OperationID: turn.HostTurnID,
				HostTurnID: turn.HostTurnID, ReplyText: turn.ReplyText,
				StreamingText: streamingText, HandoffTo: handoffTo[turn.ID],
				Error: turn.Error, PendingRequest: pendingRequest,
				Outcome: turn.Outcome, DurationMs: turn.DurationMs,
				QueueText: turn.QueueText, SteeredInto: turn.SteeredInto,
				QueueRemoved: turn.QueueRemoved, Paused: paused,
				MemberRemoved: member.RemovedAt != nil,
				Frozen:        decodeGroupFrozenTurn(turn.FrozenJSON),
				CreatedAt:     turn.CreatedAt, StartedAt: turn.StartedAt, EndedAt: turn.EndedAt,
				UpdatedAt: turn.UpdatedAt,
			})
		}
		postReceipts := make([]BotGroupReceiptSnapshot, 0, len(receiptsByPost[post.ID]))
		postReceiptList := receiptsByPost[post.ID]
		sort.SliceStable(postReceiptList, func(i, j int) bool {
			if !postReceiptList[i].CreatedAt.Equal(postReceiptList[j].CreatedAt) {
				return postReceiptList[i].CreatedAt.Before(postReceiptList[j].CreatedAt)
			}
			return postReceiptList[i].ID < postReceiptList[j].ID
		})
		for _, receipt := range postReceiptList {
			postReceipts = append(postReceipts, BotGroupReceiptSnapshot{
				ID: receipt.ID, PostID: receipt.PostID, TurnID: receipt.TurnID,
				RequestID: receipt.RequestID, Kind: receipt.Kind, MemberName: receipt.MemberName,
				Detail: receipt.Detail, Decision: receipt.Decision, Actor: receipt.Actor,
				CreatedAt: receipt.CreatedAt,
			})
		}
		postAttachments := make([]BotGroupAttachmentSnapshot, 0, len(attachmentsByPost[post.ID]))
		for _, attachment := range attachmentsByPost[post.ID] {
			postAttachments = append(postAttachments, BotGroupAttachmentSnapshot{
				ID: attachment.ID, Name: attachment.Name, Mime: attachment.Mime,
				Size: attachment.Size, Path: attachment.Path, CreatedAt: attachment.CreatedAt,
			})
		}
		var postAuthor *BotGroupPostAuthorSnapshot
		if post.AuthorKind == "bot" && post.AuthorHostID != "" && post.AuthorBotID != "" {
			postAuthor = &BotGroupPostAuthorSnapshot{
				Kind: "bot", HostID: post.AuthorHostID, BotID: post.AuthorBotID, Name: post.AuthorName,
			}
		}
		postsOut = append(postsOut, BotGroupPostSnapshot{
			ID: post.ID, GroupID: post.GroupID, Seq: post.Seq, Text: post.Text,
			Author:  postAuthor,
			Unasked: len(postTurns) == 0, Command: post.Command,
			CreatedAt: post.CreatedAt, Attachments: postAttachments,
			Turns: postTurns, Receipts: postReceipts,
		})
	}
	sort.SliceStable(pending, func(i, j int) bool {
		if !pending[i].CreatedAt.Equal(pending[j].CreatedAt) {
			return pending[i].CreatedAt.Before(pending[j].CreatedAt)
		}
		return pending[i].TurnID < pending[j].TurnID
	})
	filesOut := make([]BotGroupFileEntrySnapshot, 0, len(fileIndex))
	for _, entry := range fileIndex {
		member, ok := memberByID[entry.MemberID]
		if entry.WorkspaceKind == "bot" && (!ok || member.RemovedAt != nil) {
			continue
		}
		filesOut = append(filesOut, BotGroupFileEntrySnapshot{
			GroupID: entry.GroupID, MemberID: entry.MemberID, MemberName: member.Name,
			WorkspaceKind: entry.WorkspaceKind, HostID: entry.HostID, BotID: entry.BotID,
			Path: entry.Path, Change: entry.Change, UpdatedAt: entry.UpdatedAt,
		})
	}
	sort.SliceStable(filesOut, func(i, j int) bool {
		if filesOut[i].Path != filesOut[j].Path {
			return filesOut[i].Path < filesOut[j].Path
		}
		if !filesOut[i].UpdatedAt.Equal(filesOut[j].UpdatedAt) {
			return filesOut[i].UpdatedAt.Before(filesOut[j].UpdatedAt)
		}
		return filesOut[i].MemberID < filesOut[j].MemberID
	})
	return BotGroupSnapshot{
		ID: group.ID, Name: group.Name, HostID: group.HostID,
		HostName: hostNameOf(hosts, group.HostID), HostOnline: hostOnline,
		Folder: group.Folder, WorkspacePath: group.WorkspacePath, Stopped: group.Stopped,
		ReplyMode: group.ReplyMode, Revision: group.Revision, LocalMemberCount: localCount,
		CreatedAt: group.CreatedAt, UpdatedAt: group.UpdatedAt,
		Members: membersOut, Posts: postsOut, PendingRequests: pending, Files: filesOut,
	}, nil
}

func turnSessionID(turn BotGroupTurn, member BotGroupMember) string {
	if turn.SessionID != "" {
		return turn.SessionID
	}
	return member.SessionID
}

func decodeGroupFrozenTurn(raw string) *BotGroupFrozenTurnSnapshot {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var frozen BotGroupFrozenTurnSnapshot
	if err := json.Unmarshal([]byte(raw), &frozen); err != nil {
		return nil
	}
	if frozen.Turn == nil && len(frozen.Items) == 0 {
		return nil
	}
	return &frozen
}

func (g *botGroupService) activeWorkersByMember(ctx context.Context) map[string][]BotGroupWorkerSnapshot {
	dispatches, err := g.s.store.listActiveBotDispatches(ctx)
	if err != nil {
		return nil
	}
	out := make(map[string][]BotGroupWorkerSnapshot)
	for _, dispatch := range dispatches {
		key := dispatch.BotHostID + "\x00" + dispatch.BotID
		out[key] = append(out[key], groupWorkerSnapshot(dispatch))
	}
	return out
}

func (g *botGroupService) turnWorkersByTurn(ctx context.Context, groupID string) map[string][]BotGroupWorkerSnapshot {
	links, err := g.s.store.listBotGroupWorkerLinksForGroup(ctx, groupID)
	if err != nil || len(links) == 0 {
		return nil
	}
	out := make(map[string][]BotGroupWorkerSnapshot)
	for _, link := range links {
		dispatch, err := g.s.store.getBotDispatch(ctx, link.DispatchID)
		if err != nil {
			continue
		}
		out[link.TurnID] = append(out[link.TurnID], groupWorkerSnapshot(dispatch))
	}
	return out
}

func groupWorkerSnapshot(dispatch BotDispatch) BotGroupWorkerSnapshot {
	return BotGroupWorkerSnapshot{
		ID: dispatch.ID, Title: dispatch.Title, Status: dispatch.Status, Branch: dispatch.Branch,
		Placement:  normalizeWorkerPlacement(dispatch.Placement),
		WorktreeID: dispatch.WorktreeID, WorktreePath: dispatch.WorktreePath,
		SessionID: dispatch.SessionID, HostID: dispatch.TargetHostID, RepoID: dispatch.RepoID,
		BotHostID: dispatch.BotHostID, BotID: dispatch.BotID,
		Error: dispatch.Error, Report: clipText(dispatch.Report, 600),
		CreatedAt: dispatch.CreatedAt, UpdatedAt: dispatch.UpdatedAt, EndedAt: dispatch.EndedAt,
	}
}

func activeWorkersForMember(workers map[string][]BotGroupWorkerSnapshot, member BotGroupMember) []BotGroupWorkerSnapshot {
	if len(workers) == 0 {
		return nil
	}
	return workers[member.BotHostID+"\x00"+member.BotID]
}

func (g *botGroupService) recordStreamingLocked(turn BotGroupTurn, history *protocol.SessionChatHistoryResult) {
	if turn.Status != groupTurnRunning && turn.Status != groupTurnDelivering {
		return
	}
	if history == nil || history.Streaming == nil || strings.TrimSpace(history.Streaming.Text) == "" {
		return
	}
	if history.Streaming.TurnID != "" && history.Streaming.TurnID != turn.HostTurnID {
		return
	}
	text := limitUTF8(history.Streaming.Text, groupMaxReplyBytes)
	if g.streaming[turn.ID] == text {
		return
	}
	if g.streaming == nil {
		g.streaming = make(map[string]string)
	}
	g.streaming[turn.ID] = text
	g.hub.markGroup(turn.GroupID)
}

func (g *botGroupService) clearStreamingLocked(turnID string) {
	delete(g.streaming, turnID)
}

func activeTurnsByMember(turns []BotGroupTurn) map[string]*BotGroupTurn {
	out := make(map[string]*BotGroupTurn)
	for index := range turns {
		turn := &turns[index]
		switch turn.Status {
		case groupTurnWaiting, groupTurnRunning, groupTurnDelivering:
		default:
			continue
		}
		existing, ok := out[turn.MemberID]
		if !ok || (turn.Status == groupTurnWaiting && existing.Status != groupTurnWaiting) {
			out[turn.MemberID] = turn
		}
	}
	return out
}

// updateGroup applies an optional rename and/or reply-mode change. At least
// one field must be supplied.
func (g *botGroupService) updateGroup(ctx context.Context, groupID string, rawName *string, replyMode *BotGroupReplyMode, expectedRevision *int) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	if rawName == nil && replyMode == nil {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "name or replyMode is required")
	}
	var name string
	var err error
	if rawName != nil {
		name, err = normalizeGroupName(*rawName)
		if err != nil {
			return BotGroupSnapshot{}, err
		}
	}
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	if expectedRevision != nil && *expectedRevision != group.Revision {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupConflict,
			"this group changed since it was loaded")
	}
	var resolvedReplyMode *BotGroupReplyMode
	if replyMode != nil {
		active, listErr := g.s.store.listBotGroupMembers(ctx, group.ID, false)
		if listErr != nil {
			return BotGroupSnapshot{}, listErr
		}
		mode, modeErr := validateGroupReplyMode(*replyMode, activeMemberBotIDs(active))
		if modeErr != nil {
			return BotGroupSnapshot{}, modeErr
		}
		resolvedReplyMode = &mode
	}
	now := g.now().UTC()
	if rawName != nil {
		if err := g.s.store.updateBotGroupName(ctx, group.ID, name, now); err != nil {
			return BotGroupSnapshot{}, err
		}
		group.Name = name
	}
	if resolvedReplyMode != nil {
		if err := g.s.store.updateBotGroupReplyMode(ctx, group.ID, *resolvedReplyMode, now); err != nil {
			return BotGroupSnapshot{}, err
		}
		group.ReplyMode = *resolvedReplyMode
	}
	if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
		group = refreshed
	}
	snap, err := g.snapshotLocked(ctx, group, g.hostMap(ctx))
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(groupID)
	return snap, nil
}

func (g *botGroupService) stopGroup(ctx context.Context, groupID, memberID string) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	active, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	var targets []BotGroupMember
	if strings.TrimSpace(memberID) != "" {
		for _, member := range active {
			if member.ID == memberID {
				targets = append(targets, member)
				break
			}
		}
		if len(targets) == 0 {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrNotFound, "member not found")
		}
	} else {
		targets = append(targets, active...)
	}
	maxSeq, err := g.s.store.maxBotGroupPostSeq(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	now := g.now().UTC()
	hosts := g.hostMap(ctx)
	for _, member := range targets {
		g.stopMemberTurnsLocked(ctx, group, member, maxSeq, hosts, now)
		if err := g.s.store.setBotGroupMemberStoppedThrough(ctx, member.ID, maxSeq); err != nil {
			return BotGroupSnapshot{}, err
		}
	}
	if strings.TrimSpace(memberID) == "" {
		if err := g.s.store.setBotGroupStopped(ctx, group.ID, true, now); err != nil {
			return BotGroupSnapshot{}, err
		}
		group.Stopped = true
		stoppedAt := now
		group.StoppedAt = &stoppedAt
	} else if _, err := g.s.store.bumpBotGroupRevision(ctx, group.ID, now); err != nil {
		return BotGroupSnapshot{}, err
	}
	if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
		group = refreshed
	}
	snap, err := g.snapshotLocked(ctx, group, g.hostMap(ctx))
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(groupID)
	return snap, nil
}

// stopMemberTurnsLocked stops the member's active seat turn and keeps queued
// turns paused (held by stopped_through_seq) so they are not lost.
func (g *botGroupService) stopMemberTurnsLocked(
	ctx context.Context, group BotGroup, member BotGroupMember, cutoffSeq int64,
	hosts map[string]HostInfo, now time.Time,
) {
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, group.ID)
	if err != nil {
		return
	}
	memberHostOnline := hostOnlineOf(hosts, member.BotHostID)
	for _, turn := range turns {
		if turn.MemberID != member.ID {
			continue
		}
		switch turn.Status {
		case groupTurnQueued, groupTurnWaitingHost:
			// Held paused by the member cutoff; later Resume or a new post delivers it.
			continue
		case groupTurnDelivering, groupTurnRunning, groupTurnWaiting:
		default:
			continue
		}
		sessionID := turnSessionID(turn, member)
		frozen := ""
		if turn.HostTurnID != "" && memberHostOnline && sessionID != "" {
			frozen = g.fetchGroupTurnFrozen(ctx, member.BotHostID, sessionID, turn)
			_ = g.callHost(ctx, member.BotHostID, protocol.MethodSessionCancelTurn,
				protocol.SessionCancelTurnParams{SessionID: sessionID, TurnID: turn.HostTurnID}, nil, 10*time.Second)
		}
		_, _ = g.s.store.cancelBotGroupTurn(ctx, turn.ID, "", "stopped", frozen,
			groupTurnDurationMs(turn, now), now)
	}
}

func (g *botGroupService) resumeGroupQueue(ctx context.Context, groupID, memberID string) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	active, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	now := g.now().UTC()
	if strings.TrimSpace(memberID) == "" {
		for _, member := range active {
			if err := g.s.store.clearBotGroupMemberStoppedThrough(ctx, member.ID); err != nil {
				return BotGroupSnapshot{}, err
			}
		}
	} else {
		found := false
		for _, member := range active {
			if member.ID == memberID {
				found = true
				if err := g.s.store.clearBotGroupMemberStoppedThrough(ctx, member.ID); err != nil {
					return BotGroupSnapshot{}, err
				}
				break
			}
		}
		if !found {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrNotFound, "member not found")
		}
	}
	if group.Stopped {
		if err := g.s.store.setBotGroupStopped(ctx, group.ID, false, now); err != nil {
			return BotGroupSnapshot{}, err
		}
		group.Stopped = false
		group.StoppedAt = nil
	} else if _, err := g.s.store.bumpBotGroupRevision(ctx, group.ID, now); err != nil {
		return BotGroupSnapshot{}, err
	}
	if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
		group = refreshed
	}
	g.deliverQueuedTurnsLocked(ctx)
	snap, err := g.snapshotLocked(ctx, group, g.hostMap(ctx))
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(groupID)
	return snap, nil
}

func (g *botGroupService) cancelGroupActiveTurnsLocked(ctx context.Context, group BotGroup, errText, outcome string, now time.Time) {
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, group.ID)
	if err != nil {
		return
	}
	hosts := g.hostMap(ctx)
	membersById := make(map[string]BotGroupMember)
	for _, turn := range turns {
		switch turn.Status {
		case groupTurnQueued, groupTurnWaitingHost, groupTurnDelivering, groupTurnRunning, groupTurnWaiting:
		default:
			continue
		}
		member, ok := membersById[turn.MemberID]
		if !ok {
			member, _ = g.s.store.getBotGroupMember(ctx, turn.MemberID)
			membersById[turn.MemberID] = member
		}
		sessionID := turnSessionID(turn, member)
		frozen := ""
		if (turn.Status == groupTurnRunning || turn.Status == groupTurnWaiting) && turn.HostTurnID != "" {
			if member.BotHostID != "" && sessionID != "" && hostOnlineOf(hosts, member.BotHostID) {
				frozen = g.fetchGroupTurnFrozen(ctx, member.BotHostID, sessionID, turn)
				_ = g.callHost(ctx, member.BotHostID, protocol.MethodSessionCancelTurn,
					protocol.SessionCancelTurnParams{SessionID: sessionID, TurnID: turn.HostTurnID}, nil, 10*time.Second)
			}
		}
		_, _ = g.s.store.cancelBotGroupTurn(ctx, turn.ID, errText, outcome, frozen,
			groupTurnDurationMs(turn, now), now)
	}
}

func (g *botGroupService) enqueueCleanup(
	ctx context.Context, groupID, hostID, botID, kind, folder string,
	memberBotIDs []string, keepHistory bool,
) error {
	raw := "[]"
	if len(memberBotIDs) > 0 {
		data, err := json.Marshal(memberBotIDs)
		if err != nil {
			return err
		}
		raw = string(data)
	}
	now := g.now().UTC()
	if err := g.s.store.insertBotGroupCleanup(ctx, BotGroupCleanup{
		ID: "gcln_" + randomHex(12), GroupID: groupID, HostID: hostID, BotID: botID,
		Kind: kind, Folder: folder, MembersJSON: raw, KeepHistory: keepHistory,
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		return err
	}
	g.s.logger.Info("group cleanup enqueued", "kind", kind, "groupId", groupID, "hostId", hostID,
		"botId", botID, "keepHistory", keepHistory)
	return nil
}

func (g *botGroupService) deleteGroup(ctx context.Context, groupID string) error {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		g.s.logger.Error("group delete step failed", "step", "require-group", "groupId", groupID, "error", err)
		return err
	}
	setAPIErrorHostID(ctx, group.HostID)
	now := g.now().UTC()
	g.cancelGroupActiveTurnsLocked(ctx, group, "The room was deleted.", "stopped", now)
	members, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		g.s.logger.Error("group delete step failed", "step", "list-members", "groupId", group.ID, "hostId", group.HostID, "error", err)
		return err
	}
	hosts := g.hostMap(ctx)
	roomHostOnline := hostOnlineOf(hosts, group.HostID)
	var roomHostMembers []string
	for _, member := range members {
		if member.BotHostID == group.HostID {
			roomHostMembers = append(roomHostMembers, member.BotID)
		}
	}

	// Step 1: stop every reachable seat reversibly. Seat rows and chat
	// transcripts stay in place so a failed workspace delete leaves the room
	// intact and the next post or resume restarts the seats.
	stoppedMembers := make(map[string]bool, len(members))
	for _, member := range members {
		if member.BotHostID == group.HostID {
			if !roomHostOnline {
				continue
			}
		} else if !hostOnlineOf(hosts, member.BotHostID) {
			continue
		}
		closeErr := g.closeMemberSeat(ctx, member.BotHostID, group.ID, member.BotID, true)
		if closeErr != nil {
			code := rpcErrorCode(closeErr)
			if code == protocol.ErrHostOffline {
				if member.BotHostID == group.HostID {
					roomHostOnline = false
				}
				continue
			}
			if code != protocol.ErrGroupNotFound && code != protocol.ErrBotNotFound && code != protocol.ErrSessionNotFound {
				g.s.logger.Error("group delete step failed", "step", "close-seat", "groupId", group.ID,
					"hostId", member.BotHostID, "botId", member.BotID, "memberCount", len(members), "error", closeErr)
				return closeErr
			}
		}
		stoppedMembers[member.ID] = true
	}

	// Step 2: remove the shared workspace folder. Nothing irreversible has
	// happened yet; on failure the typed error is returned with the room,
	// posts, members and seat history intact (seats only stopped).
	if roomHostOnline {
		var result map[string]any
		workspaceErr := g.callHost(ctx, group.HostID, protocol.MethodGroupWorkspaceDelete,
			protocol.GroupWorkspaceDeleteParams{GroupID: group.ID}, &result, 30*time.Second)
		if workspaceErr != nil {
			code := rpcErrorCode(workspaceErr)
			switch code {
			case protocol.ErrHostOffline:
				roomHostOnline = false
			case protocol.ErrGroupNotFound, protocol.ErrBotNotFound:
				// Already gone.
			default:
				g.s.logger.Error("group delete step failed", "step", "workspace-delete", "groupId", group.ID,
					"hostId", group.HostID, "memberCount", len(members), "folder", group.Folder, "error", workspaceErr)
				return workspaceErr
			}
		}
	}

	// Step 3: the folder is gone (or its host is offline and a cleanup job
	// finishes the host side). Remove seat rows/history, queue offline
	// cleanups, then delete the API room row.
	if roomHostOnline {
		for _, member := range members {
			if member.BotHostID != group.HostID {
				continue
			}
			if err := g.removeMemberSeatAfterDelete(ctx, group.ID, member, len(members)); err != nil {
				return err
			}
		}
	} else if err := g.enqueueCleanup(ctx, group.ID, group.HostID, "", "workspace", group.Folder, roomHostMembers, false); err != nil {
		g.s.logger.Error("group delete step failed", "step", "enqueue-cleanup", "groupId", group.ID,
			"hostId", group.HostID, "memberCount", len(members), "error", err)
		return err
	}
	for _, member := range members {
		if member.BotHostID == group.HostID {
			continue
		}
		if !stoppedMembers[member.ID] {
			if err := g.enqueueCleanup(ctx, group.ID, member.BotHostID, member.BotID, "seat", "", nil, false); err != nil {
				g.s.logger.Error("group delete step failed", "step", "enqueue-cleanup", "groupId", group.ID,
					"hostId", member.BotHostID, "memberCount", len(members), "error", err)
				return err
			}
			continue
		}
		if err := g.removeMemberSeatAfterDelete(ctx, group.ID, member, len(members)); err != nil {
			return err
		}
	}
	if err := g.s.store.deleteBotGroup(ctx, group.ID); err != nil {
		g.s.logger.Error("group delete step failed", "step", "db-delete", "groupId", group.ID,
			"hostId", group.HostID, "memberCount", len(members), "error", err)
		return err
	}
	g.hub.markAll()
	g.hub.markGroup(groupID)
	return nil
}

// removeMemberSeatAfterDelete removes a seat row and its history once the
// shared workspace is gone. A host that went offline is queued for cleanup.
func (g *botGroupService) removeMemberSeatAfterDelete(ctx context.Context, groupID string, member BotGroupMember, memberCount int) error {
	closeErr := g.closeMemberSeat(ctx, member.BotHostID, groupID, member.BotID, false)
	if closeErr == nil {
		return nil
	}
	code := rpcErrorCode(closeErr)
	if code == protocol.ErrHostOffline {
		if err := g.enqueueCleanup(ctx, groupID, member.BotHostID, member.BotID, "seat", "", nil, false); err != nil {
			g.s.logger.Error("group delete step failed", "step", "enqueue-cleanup", "groupId", groupID,
				"hostId", member.BotHostID, "memberCount", memberCount, "error", err)
			return err
		}
		return nil
	}
	if code == protocol.ErrGroupNotFound || code == protocol.ErrBotNotFound || code == protocol.ErrSessionNotFound {
		return nil
	}
	g.s.logger.Error("group delete step failed", "step", "remove-seat", "groupId", groupID,
		"hostId", member.BotHostID, "botId", member.BotID, "memberCount", memberCount, "error", closeErr)
	return closeErr
}

const (
	cleanupRetryBaseBackoff = 2 * time.Second
	cleanupRetryMaxBackoff  = time.Minute
)

// cleanupRetryBackoff grows the delay between cleanup attempts so a stale
// workspace cleanup backs off instead of spinning every tick.
func cleanupRetryBackoff(attempts int) time.Duration {
	if attempts <= 0 {
		return 0
	}
	delay := cleanupRetryBaseBackoff
	for step := 1; step < attempts; step++ {
		if delay >= cleanupRetryMaxBackoff {
			return cleanupRetryMaxBackoff
		}
		delay *= 2
	}
	if delay > cleanupRetryMaxBackoff {
		return cleanupRetryMaxBackoff
	}
	return delay
}

func (g *botGroupService) retryCleanupsLocked(ctx context.Context) {
	cleanups, err := g.s.store.listBotGroupCleanups(ctx, 50)
	if err != nil {
		g.s.logger.Warn("group cleanup list failed", "error", err)
		return
	}
	if len(cleanups) == 0 {
		return
	}
	now := g.now().UTC()
	for _, job := range cleanups {
		if ctx.Err() != nil {
			return
		}
		if backoff := cleanupRetryBackoff(job.Attempts); backoff > 0 && now.Before(job.UpdatedAt.Add(backoff)) {
			continue
		}
		if !g.s.hosts.IsOnline(job.HostID) {
			continue
		}
		switch job.Kind {
		case "seat":
			closeErr := g.closeMemberSeat(ctx, job.HostID, job.GroupID, job.BotID, job.KeepHistory)
			if closeErr == nil || cleanupHostGone(closeErr) {
				g.completeGroupCleanup(ctx, job)
			} else if rpcErrorCode(closeErr) != protocol.ErrHostOffline {
				g.failGroupCleanupAttempt(ctx, job, now, closeErr)
			}
		case "workspace":
			var botIDs []string
			if job.MembersJSON != "" {
				_ = json.Unmarshal([]byte(job.MembersJSON), &botIDs)
			}
			hostOffline := false
			for _, botID := range botIDs {
				closeErr := g.closeMemberSeat(ctx, job.HostID, job.GroupID, botID, false)
				if closeErr == nil || cleanupHostGone(closeErr) {
					continue
				}
				if rpcErrorCode(closeErr) == protocol.ErrHostOffline {
					hostOffline = true
					break
				}
				g.s.logger.Warn("group cleanup step failed", "step", "close-seat", "kind", job.Kind,
					"hostId", job.HostID, "groupId", job.GroupID, "botId", botID,
					"attempts", job.Attempts+1, "lastError", closeErr)
			}
			if hostOffline {
				continue
			}
			var result map[string]any
			workspaceErr := g.callHost(ctx, job.HostID, protocol.MethodGroupWorkspaceDelete,
				protocol.GroupWorkspaceDeleteParams{GroupID: job.GroupID}, &result, 30*time.Second)
			if workspaceErr == nil || cleanupHostGone(workspaceErr) {
				g.completeGroupCleanup(ctx, job)
			} else if rpcErrorCode(workspaceErr) != protocol.ErrHostOffline {
				g.failGroupCleanupAttempt(ctx, job, now, workspaceErr)
			}
		default:
			_ = g.s.store.deleteBotGroupCleanup(ctx, job.ID)
		}
	}
}

func (g *botGroupService) completeGroupCleanup(ctx context.Context, job BotGroupCleanup) {
	if err := g.s.store.deleteBotGroupCleanup(ctx, job.ID); err != nil {
		g.s.logger.Warn("group cleanup completion update failed", "kind", job.Kind, "hostId", job.HostID,
			"groupId", job.GroupID, "attempts", job.Attempts, "error", err)
		return
	}
	g.s.logger.Info("group cleanup completed", "kind", job.Kind, "hostId", job.HostID,
		"groupId", job.GroupID, "botId", job.BotID, "attempts", job.Attempts)
}

func (g *botGroupService) failGroupCleanupAttempt(ctx context.Context, job BotGroupCleanup, now time.Time, cause error) {
	attempts := job.Attempts + 1
	if err := g.s.store.markBotGroupCleanupAttempt(ctx, job.ID, now); err != nil {
		g.s.logger.Warn("group cleanup attempt update failed", "kind", job.Kind, "hostId", job.HostID,
			"groupId", job.GroupID, "attempts", attempts, "error", err)
	}
	g.s.logger.Warn("group cleanup attempt failed", "kind", job.Kind, "hostId", job.HostID,
		"groupId", job.GroupID, "botId", job.BotID, "attempts", attempts,
		"backoff", cleanupRetryBackoff(attempts).String(), "lastError", cause)
}

func cleanupHostGone(err error) bool {
	code := rpcErrorCode(err)
	return code == protocol.ErrGroupNotFound || code == protocol.ErrBotNotFound ||
		code == protocol.ErrSessionNotFound
}

func (g *botGroupService) addMember(ctx context.Context, groupID, hostID, botID string) (BotGroupSnapshot, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	hostID = strings.TrimSpace(hostID)
	botID = strings.TrimSpace(botID)
	if hostID == "" || botID == "" {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "hostId and botId are required")
	}
	hosts := g.hostMap(ctx)
	if !hostOnlineOf(hosts, hostID) {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "the bot's host is offline")
	}
	var bot protocol.BotSnapshot
	if err := g.callHost(ctx, hostID, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: botID}, &bot, 15*time.Second); err != nil {
		return BotGroupSnapshot{}, err
	}
	active, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	hasLocal := false
	for _, existing := range active {
		if existing.BotHostID == group.HostID {
			hasLocal = true
			break
		}
	}
	if !hasLocal && hostID != group.HostID {
		return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupLastLocalMember,
			"A group needs at least one bot on this computer")
	}
	nameKey := strings.ToLower(strings.TrimSpace(bot.Name))
	for _, existing := range active {
		if existing.BotHostID == hostID && existing.BotID == botID {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupMemberConflict,
				fmt.Sprintf("%s is already in this room", existing.Name))
		}
		if strings.ToLower(strings.TrimSpace(existing.Name)) == nameKey {
			return BotGroupSnapshot{}, protocol.Errorf(protocol.ErrGroupMemberConflict,
				fmt.Sprintf("a bot named %s is already in this room", strings.TrimSpace(bot.Name)))
		}
	}
	now := g.now().UTC()
	identity := botSnapshotAvatarIdentity(bot)
	member := BotGroupMember{
		ID: "gmem_" + randomHex(12), GroupID: group.ID, BotHostID: hostID, BotID: bot.ID,
		Name: strings.TrimSpace(bot.Name), Role: strings.TrimSpace(bot.Role),
		AvatarShape: bot.AvatarShape, AvatarColor: bot.AvatarColor,
		AvatarSprite: identity.Sprite, AvatarAccent: identity.Accent, JoinedAt: now,
	}
	if err := g.s.store.insertBotGroupMember(ctx, member); err != nil {
		return BotGroupSnapshot{}, err
	}
	seat, err := g.ensureMemberSeat(ctx, group, &member, false)
	if err != nil {
		_ = g.closeMemberSeat(context.Background(), hostID, group.ID, botID, false)
		_ = g.s.store.deleteBotGroupMember(context.Background(), member.ID)
		return BotGroupSnapshot{}, err
	}
	member.SessionID = seat.ID
	if _, err := g.s.store.bumpBotGroupRevision(ctx, group.ID, now); err != nil {
		return BotGroupSnapshot{}, err
	}
	if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
		group = refreshed
	}
	snap, err := g.snapshotLocked(ctx, group, hosts)
	if err != nil {
		return BotGroupSnapshot{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(group.ID)
	return snap, nil
}

type groupMemberRemoveGuard struct {
	HostID string
}

func (g *botGroupService) removeMember(ctx context.Context, groupID, memberID string) (BotGroupSnapshot, error) {
	snap, _, err := g.removeMemberChecked(ctx, groupID, memberID, nil)
	return snap, err
}

func (g *botGroupService) removeMemberForBot(
	ctx context.Context, groupID, memberID, hostID string,
) (BotGroupSnapshot, BotGroupMember, error) {
	return g.removeMemberChecked(ctx, groupID, memberID, &groupMemberRemoveGuard{HostID: hostID})
}

func (g *botGroupService) memberHasActiveWorkLocked(ctx context.Context, groupID string, member BotGroupMember) (bool, error) {
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, groupID)
	if err != nil {
		return false, err
	}
	for _, turn := range turns {
		if turn.MemberID != member.ID {
			continue
		}
		switch turn.Status {
		case groupTurnQueued, groupTurnWaitingHost, groupTurnDelivering, groupTurnRunning, groupTurnWaiting:
			return true, nil
		}
	}
	dispatches, err := g.s.store.listActiveBotDispatches(ctx)
	if err != nil {
		return false, err
	}
	for _, dispatch := range dispatches {
		if dispatch.BotHostID == member.BotHostID && dispatch.BotID == member.BotID {
			return true, nil
		}
	}
	return false, nil
}

func (g *botGroupService) removeMemberChecked(
	ctx context.Context, groupID, memberID string, guard *groupMemberRemoveGuard,
) (BotGroupSnapshot, BotGroupMember, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if guard != nil && group.HostID != guard.HostID {
		return BotGroupSnapshot{}, BotGroupMember{}, protocol.Errorf(protocol.ErrForbidden, "permission denied: this room belongs to another host")
	}
	member, err := g.s.store.getBotGroupMember(ctx, memberID)
	if errors.Is(err, ErrNotFound) || (err == nil && (member.GroupID != group.ID || member.RemovedAt != nil)) {
		return BotGroupSnapshot{}, BotGroupMember{}, protocol.Errorf(protocol.ErrNotFound, "member not found")
	}
	if err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if guard != nil {
		active, activeErr := g.memberHasActiveWorkLocked(ctx, group.ID, member)
		if activeErr != nil {
			return BotGroupSnapshot{}, BotGroupMember{}, activeErr
		}
		if active {
			return BotGroupSnapshot{}, BotGroupMember{}, protocol.Errorf(protocol.ErrConflict,
				"member has active work; owner approval flow comes in stage 2")
		}
	}
	active, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if member.BotHostID == group.HostID {
		local := 0
		for _, candidate := range active {
			if candidate.BotHostID == group.HostID {
				local++
			}
		}
		if local <= 1 {
			return BotGroupSnapshot{}, BotGroupMember{}, protocol.Errorf(protocol.ErrGroupLastLocalMember,
				"A group needs at least one bot on this computer")
		}
	}
	hosts := g.hostMap(ctx)
	now := g.now().UTC()
	// Cancel/freeze turns while the seat is still readable, then keep the old
	// seat as read-only history.
	g.cancelMemberTurnsLocked(ctx, group, member, "The member was removed from the room.", "member_removed", now)
	if hostOnlineOf(hosts, member.BotHostID) {
		closeErr := g.closeMemberSeat(ctx, member.BotHostID, group.ID, member.BotID, true)
		if closeErr != nil && !cleanupHostGone(closeErr) {
			code := rpcErrorCode(closeErr)
			if code == protocol.ErrHostOffline {
				if err := g.enqueueCleanup(ctx, group.ID, member.BotHostID, member.BotID, "seat", "", nil, true); err != nil {
					return BotGroupSnapshot{}, BotGroupMember{}, err
				}
			} else {
				return BotGroupSnapshot{}, BotGroupMember{}, closeErr
			}
		}
	} else if err := g.enqueueCleanup(ctx, group.ID, member.BotHostID, member.BotID, "seat", "", nil, true); err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if err := g.s.store.markBotGroupMemberRemoved(ctx, member.ID, now); err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if group.ReplyMode.Kind == groupReplyModeBot && group.ReplyMode.BotID == member.BotID {
		fallback := BotGroupReplyMode{Kind: groupReplyModeMentions}
		if err := g.s.store.updateBotGroupReplyMode(ctx, group.ID, fallback, now); err != nil {
			return BotGroupSnapshot{}, BotGroupMember{}, err
		}
		group.ReplyMode = fallback
	}
	if _, err := g.s.store.bumpBotGroupRevision(ctx, group.ID, now); err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
		group = refreshed
	}
	snap, err := g.snapshotLocked(ctx, group, hosts)
	if err != nil {
		return BotGroupSnapshot{}, BotGroupMember{}, err
	}
	g.hub.markAll()
	g.hub.markGroup(group.ID)
	return snap, member, nil
}

func (g *botGroupService) cancelMemberTurnsLocked(
	ctx context.Context, group BotGroup, member BotGroupMember, errText, outcome string, now time.Time,
) {
	turns, err := g.s.store.listBotGroupTurnsForGroup(ctx, group.ID)
	if err != nil {
		return
	}
	hostOnline := g.s.hosts.IsOnline(member.BotHostID)
	for _, turn := range turns {
		if turn.MemberID != member.ID {
			continue
		}
		switch turn.Status {
		case groupTurnQueued, groupTurnWaitingHost, groupTurnDelivering, groupTurnRunning, groupTurnWaiting:
		default:
			continue
		}
		sessionID := turnSessionID(turn, member)
		frozen := ""
		if hostOnline && (turn.Status == groupTurnRunning || turn.Status == groupTurnWaiting) &&
			turn.HostTurnID != "" && sessionID != "" {
			frozen = g.fetchGroupTurnFrozen(ctx, member.BotHostID, sessionID, turn)
			_ = g.callHost(ctx, member.BotHostID, protocol.MethodSessionCancelTurn,
				protocol.SessionCancelTurnParams{SessionID: sessionID, TurnID: turn.HostTurnID}, nil, 10*time.Second)
		}
		_, _ = g.s.store.cancelBotGroupTurn(ctx, turn.ID, errText, outcome, frozen,
			groupTurnDurationMs(turn, now), now)
	}
}

func (g *botGroupService) cleanupBot(ctx context.Context, hostID, botID string) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	memberships, err := g.s.store.listBotGroupMembershipsForBot(ctx, hostID, botID)
	if err != nil {
		return
	}
	now := g.now().UTC()
	for _, member := range memberships {
		group, getErr := g.s.store.getBotGroup(ctx, member.GroupID)
		if getErr != nil {
			continue
		}
		_ = g.s.store.markBotGroupMemberRemoved(ctx, member.ID, now)
		if group.ReplyMode.Kind == groupReplyModeBot && group.ReplyMode.BotID == member.BotID {
			_ = g.s.store.updateBotGroupReplyMode(ctx, group.ID,
				BotGroupReplyMode{Kind: groupReplyModeMentions}, now)
		}
		g.cancelMemberTurnsLocked(ctx, group, member, "This bot was deleted.", "member_removed", now)
		g.hub.markAll()
		g.hub.markGroup(group.ID)
	}
}

func (g *botGroupService) cleanupHost(ctx context.Context, hostID string) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	memberships, err := g.s.store.listBotGroupMembershipsForHost(ctx, hostID)
	if err != nil {
		return
	}
	now := g.now().UTC()
	for _, member := range memberships {
		group, getErr := g.s.store.getBotGroup(ctx, member.GroupID)
		if getErr != nil {
			continue
		}
		_ = g.s.store.markBotGroupMemberRemoved(ctx, member.ID, now)
		if group.ReplyMode.Kind == groupReplyModeBot && group.ReplyMode.BotID == member.BotID {
			_ = g.s.store.updateBotGroupReplyMode(ctx, group.ID,
				BotGroupReplyMode{Kind: groupReplyModeMentions}, now)
		}
		g.cancelMemberTurnsLocked(ctx, group, member, "This computer was removed.", "member_removed", now)
		g.hub.markAll()
		g.hub.markGroup(group.ID)
	}
}

type groupPostAuthorInput struct {
	HostID string
	BotID  string
	Name   string
}

func (g *botGroupService) createPost(ctx context.Context, groupID, rawText string, rawAttachmentIDs []string) (BotGroupSnapshot, error) {
	snap, _, err := g.createPostAuthored(ctx, groupID, rawText, rawAttachmentIDs, nil)
	return snap, err
}

func (g *botGroupService) createPostAuthored(
	ctx context.Context,
	groupID, rawText string,
	rawAttachmentIDs []string,
	author *groupPostAuthorInput,
) (BotGroupSnapshot, string, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	text := strings.TrimSpace(rawText)
	attachmentIDs := make([]string, 0, len(rawAttachmentIDs))
	for _, attachmentID := range rawAttachmentIDs {
		attachmentIDs = append(attachmentIDs, strings.TrimSpace(attachmentID))
	}
	if text == "" && len(attachmentIDs) == 0 {
		return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrInvalidRequest, "post text is required")
	}
	if len(text) > groupMaxPostBytes {
		return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrInvalidRequest, "post is too large")
	}
	group, err := g.requireGroup(ctx, groupID)
	if err != nil {
		return BotGroupSnapshot{}, "", err
	}
	if author != nil && group.HostID != author.HostID {
		return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrForbidden, "permission denied: this room belongs to another host")
	}
	members, err := g.s.store.listBotGroupMembers(ctx, group.ID, false)
	if err != nil {
		return BotGroupSnapshot{}, "", err
	}
	if author != nil {
		found := false
		for _, member := range members {
			if member.BotHostID == author.HostID && member.BotID == author.BotID {
				author.Name = member.Name
				found = true
				break
			}
		}
		if !found {
			return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrForbidden, "permission denied: only room members can post to this room")
		}
	}
	now := g.now().UTC()
	g.cleanupExpiredGroupAttachmentsLocked(ctx, group, now)
	if err := g.validatePostAttachments(ctx, group.ID, attachmentIDs, now); err != nil {
		return BotGroupSnapshot{}, "", err
	}
	hosts := g.hostMap(ctx)
	if !hostOnlineOf(hosts, group.HostID) {
		return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrHostOffline, "room host is offline")
	}
	hasLocal := false
	for _, member := range members {
		if member.BotHostID == group.HostID {
			hasLocal = true
			break
		}
	}
	if !hasLocal {
		return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrGroupLastLocalMember,
			"A group needs at least one bot on this computer")
	}
	if group.Stopped {
		if err := g.s.store.setBotGroupStopped(ctx, group.ID, false, now); err != nil {
			return BotGroupSnapshot{}, "", err
		}
		group.Stopped = false
		group.StoppedAt = nil
		group.UpdatedAt = now
		if refreshed, reloadErr := g.s.store.getBotGroup(ctx, group.ID); reloadErr == nil {
			group = refreshed
		}
	}
	var command *BotGroupCommand
	var targets []BotGroupMember
	trigger := groupTriggerMention
	compact := parseGroupCompactCommand(text, members, true, len(attachmentIDs) > 0)
	if compact != nil {
		targets = resolveGroupCompactAudience(compact, members, group.ReplyMode)
		if len(targets) == 0 {
			return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrInvalidRequest,
				"Mention a bot to compact, or change Replies.")
		}
		command = &compact.Command
		switch {
		case compact.Everyone:
			trigger = groupTriggerEveryone
		case len(compact.Members) > 0:
			trigger = groupTriggerMention
		case group.ReplyMode.Kind == groupReplyModeBot:
			trigger = groupTriggerDefaultReplier
		case group.ReplyMode.Kind == groupReplyModeAll:
			trigger = groupTriggerAll
		}
	} else {
		targets, trigger, _ = resolveGroupPostAudience(text, members, group.ReplyMode)
	}
	seq, err := g.s.store.maxBotGroupPostSeq(ctx, group.ID)
	if err != nil {
		return BotGroupSnapshot{}, "", err
	}
	post := BotGroupPost{
		ID: "gpost_" + randomHex(12), GroupID: group.ID, Seq: seq + 1,
		Text: text, Command: command, CreatedAt: now,
	}
	if author != nil {
		post.AuthorKind = "bot"
		post.AuthorHostID = author.HostID
		post.AuthorBotID = author.BotID
		post.AuthorName = strings.TrimSpace(author.Name)
	}
	if err := g.s.store.insertBotGroupPostWithAttachments(ctx, post, attachmentIDs); err != nil {
		if errors.Is(err, errGroupAttachmentUnavailable) {
			return BotGroupSnapshot{}, "", protocol.Errorf(protocol.ErrInvalidRequest, "attachment is not available")
		}
		return BotGroupSnapshot{}, "", err
	}
	queueSeq := int64(0)
	for _, member := range targets {
		queueSeq++
		turn := BotGroupTurn{
			ID: "gturn_" + randomHex(12), PostID: post.ID, GroupID: group.ID,
			MemberID: member.ID, Depth: 0, Attempt: 1, QueueSeq: queueSeq,
			Status: groupTurnQueued, TriggerKind: trigger, CreatedAt: now, UpdatedAt: now,
		}
		if err := g.s.store.insertBotGroupTurn(ctx, turn); err != nil {
			return BotGroupSnapshot{}, "", err
		}
	}
	g.logHandoffBeyondPreviousBudget(group.ID, post.ID, "", len(targets), len(targets), 0, 0)
	snap, err := g.snapshotLocked(ctx, group, hosts)
	if err != nil {
		return BotGroupSnapshot{}, "", err
	}
	g.hub.markAll()
	g.hub.markGroup(group.ID)
	return snap, post.ID, nil
}

// memberAvatarIdentity resolves the Prompt Sprite identity stored on a room
// member, falling back deterministically for rows created before schema v12.
func memberAvatarIdentity(member BotGroupMember) botavatar.Identity {
	return botavatar.Resolve(member.AvatarSprite, member.AvatarAccent, member.AvatarShape, member.AvatarColor, member.Name, member.Role, member.BotID)
}

// botSnapshotAvatarIdentity resolves the identity advertised by a host.
func botSnapshotAvatarIdentity(bot protocol.BotSnapshot) botavatar.Identity {
	return botavatar.Resolve(bot.AvatarSprite, bot.AvatarAccent, bot.AvatarShape, bot.AvatarColor, bot.Name, bot.Role, bot.ID)
}

// syncBotProfile propagates a Bot's updated name/role/avatar identity to its
// active room memberships. Removed members keep their historical attribution.
func (g *botGroupService) syncBotProfile(ctx context.Context, hostID string, bot protocol.BotSnapshot) {
	identity := botSnapshotAvatarIdentity(bot)
	if err := g.s.store.updateBotGroupMemberProfile(ctx, hostID, bot.ID,
		strings.TrimSpace(bot.Name), strings.TrimSpace(bot.Role),
		bot.AvatarShape, bot.AvatarColor, identity.Sprite, identity.Accent); err != nil {
		return
	}
	if g.hub != nil {
		g.hub.markAll()
	}
}
