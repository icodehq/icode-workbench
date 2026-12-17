package gitx

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"strconv"
	"strings"
)

// errStatusLimit stops the status stream when the unique-path limit is hit.
var errStatusLimit = &statusLimitError{}

type statusLimitError struct{}

func (e *statusLimitError) Error() string { return "gitx: status limit reached" }

func (e *statusLimitError) Is(target error) bool { return target == errStatusLimit }

// StatusArea identifies which side of the index a status entry describes.
type StatusArea string

const (
	AreaStaged     StatusArea = "staged"
	AreaUnstaged   StatusArea = "unstaged"
	AreaUntracked  StatusArea = "untracked"
	AreaConflicted StatusArea = "conflicted"
)

// ChangeStatus is the semantic status derived from a porcelain code.
type ChangeStatus string

const (
	ChangeModified  ChangeStatus = "modified"
	ChangeAdded     ChangeStatus = "added"
	ChangeDeleted   ChangeStatus = "deleted"
	ChangeRenamed   ChangeStatus = "renamed"
	ChangeCopied    ChangeStatus = "copied"
	ChangeUntracked ChangeStatus = "untracked"
)

func changeStatusForCode(code byte) ChangeStatus {
	switch code {
	case 'A':
		return ChangeAdded
	case 'D':
		return ChangeDeleted
	case 'R':
		return ChangeRenamed
	case 'C':
		return ChangeCopied
	case '?':
		return ChangeUntracked
	default:
		return ChangeModified
	}
}

func areaForWorktreeCode(code byte) StatusArea {
	if code == '?' {
		return AreaUntracked
	}
	return AreaUnstaged
}

// BranchHeader is the branch section of a status snapshot.
type BranchHeader struct {
	Branch   string // empty when detached
	HeadOID  string // empty when unborn
	Upstream string
	Ahead    int
	Behind   int
}

// StatusEntry is one changed path in one area.
type StatusEntry struct {
	Path      string
	OldPath   string
	Code      string // two-character porcelain code, e.g. "M ", " M", "??"
	Area      StatusArea
	Status    ChangeStatus
	Additions *int
	Deletions *int
	Binary    bool
}

// Status is a parsed status snapshot.
type Status struct {
	Branch       BranchHeader
	Entries      []StatusEntry
	StatusLength int
	LimitHit     bool
	Revision     string
}

// StatusOptions controls a status read.
type StatusOptions struct {
	// Limit overrides Options.StatusLimit when positive.
	Limit int
	// IncludeStats attaches numstat counts to staged/unstaged entries.
	IncludeStats bool
}

// statusParser is an incremental porcelain v2 -z parser.
type statusParser struct {
	limit   int
	pending []byte

	branch       BranchHeader
	entries      []StatusEntry
	seen         map[string]struct{}
	statusLength int
	limitHit     bool
	stopped      bool

	pendingRename    bool
	pendingStagedIdx []int
}

func newStatusParser(limit int) *statusParser {
	if limit <= 0 {
		limit = defaultStatusLimit
	}
	return &statusParser{limit: limit, seen: make(map[string]struct{})}
}

// Write consumes a stdout chunk. It returns errStatusLimit once the record
// limit is reached so the caller can stop the Git process.
func (p *statusParser) Write(chunk []byte) error {
	if p.stopped {
		return errStatusLimit
	}
	p.pending = append(p.pending, chunk...)
	for {
		separator := bytes.IndexByte(p.pending, 0)
		if separator < 0 {
			return nil
		}
		record := string(p.pending[:separator])
		p.pending = p.pending[separator+1:]
		p.consume(record)
		if p.stopped {
			return errStatusLimit
		}
	}
}

func (p *statusParser) consume(record string) {
	if p.pendingRename {
		for _, index := range p.pendingStagedIdx {
			p.entries[index].OldPath = record
		}
		p.pendingRename = false
		p.pendingStagedIdx = nil
		return
	}
	if record == "" {
		return
	}

	switch record[0] {
	case '#':
		p.consumeHeader(record)
	case '?':
		path := record[2:]
		if path == "" || internalTempPath(path) {
			return
		}
		if p.beginPath(path) {
			p.entries = append(p.entries, StatusEntry{
				Path: path, Code: "??", Area: AreaUntracked, Status: ChangeUntracked,
			})
		}
	case '1':
		p.consumeOrdinary(record)
	case '2':
		p.consumeRename(record)
	case 'u':
		p.consumeUnmerged(record)
	}
}

func (p *statusParser) consumeHeader(record string) {
	payload := strings.TrimPrefix(record, "# ")
	key, value, ok := strings.Cut(payload, " ")
	if !ok {
		return
	}
	switch key {
	case "branch.oid":
		if value == "(initial)" || value == "" {
			p.branch.HeadOID = ""
		} else {
			p.branch.HeadOID = value
		}
	case "branch.head":
		if value == "(detached)" || value == "" {
			p.branch.Branch = ""
		} else {
			p.branch.Branch = value
		}
	case "branch.upstream":
		p.branch.Upstream = value
	case "branch.ab":
		ahead, behind, ok := parseAheadBehind(value)
		if ok {
			p.branch.Ahead = ahead
			p.branch.Behind = behind
		}
	}
}

func parseAheadBehind(value string) (int, int, bool) {
	fields := strings.Fields(value)
	if len(fields) != 2 {
		return 0, 0, false
	}
	aheadField, okA := strings.CutPrefix(fields[0], "+")
	behindField, okB := strings.CutPrefix(fields[1], "-")
	if !okA || !okB {
		return 0, 0, false
	}
	ahead, errA := strconv.Atoi(aheadField)
	behind, errB := strconv.Atoi(behindField)
	if errA != nil || errB != nil {
		return 0, 0, false
	}
	return ahead, behind, true
}

func (p *statusParser) consumeOrdinary(record string) {
	fields := strings.Split(record, " ")
	if len(fields) < 9 || len(fields[1]) < 2 {
		return
	}
	path := strings.Join(fields[8:], " ")
	if path == "" {
		return
	}
	if !p.beginPath(path) {
		return
	}
	p.appendXY(fields[1], path, false)
}

func (p *statusParser) consumeRename(record string) {
	fields := strings.Split(record, " ")
	if len(fields) < 10 || len(fields[1]) < 2 {
		return
	}
	path := strings.Join(fields[9:], " ")
	if path == "" {
		return
	}
	if !p.beginPath(path) {
		return
	}
	p.appendXY(fields[1], path, true)
}

// appendXY appends the staged (X) and worktree (Y) entries for a record.
func (p *statusParser) appendXY(xy, path string, rename bool) {
	stagedIndexes := make([]int, 0, 1)
	if xy[0] != '.' && xy[0] != ' ' {
		p.entries = append(p.entries, StatusEntry{
			Path:   path,
			Code:   string(xy[0]) + " ",
			Area:   AreaStaged,
			Status: changeStatusForCode(xy[0]),
		})
		stagedIndexes = append(stagedIndexes, len(p.entries)-1)
	}
	if xy[1] != '.' && xy[1] != ' ' {
		p.entries = append(p.entries, StatusEntry{
			Path:   path,
			Code:   " " + string(xy[1]),
			Area:   areaForWorktreeCode(xy[1]),
			Status: changeStatusForCode(xy[1]),
		})
	}
	if rename && len(stagedIndexes) > 0 {
		p.pendingRename = true
		p.pendingStagedIdx = stagedIndexes
	}
}

func (p *statusParser) consumeUnmerged(record string) {
	fields := strings.Split(record, " ")
	if len(fields) < 11 || len(fields[1]) < 2 {
		return
	}
	path := strings.Join(fields[10:], " ")
	if path == "" {
		return
	}
	if !p.beginPath(path) {
		return
	}
	p.entries = append(p.entries, StatusEntry{
		Path:   path,
		Code:   fields[1],
		Area:   AreaConflicted,
		Status: changeStatusForCode(fields[1][0]),
	})
}

func (p *statusParser) beginPath(path string) bool {
	if _, seen := p.seen[path]; seen {
		return false
	}
	if p.statusLength >= p.limit {
		p.limitHit = true
		p.stopped = true
		return false
	}
	p.seen[path] = struct{}{}
	p.statusLength++
	return true
}

// finish builds the snapshot. A partial trailing record is ignored because the
// read was stopped or cut mid-record.
func (p *statusParser) finish() Status {
	if !p.stopped && len(p.pending) > 0 && !p.pendingRename {
		record := string(p.pending)
		p.pending = nil
		p.consume(record)
	}
	return Status{
		Branch:       p.branch,
		Entries:      p.entries,
		StatusLength: p.statusLength,
		LimitHit:     p.limitHit,
		Revision:     p.revision(),
	}
}

func (p *statusParser) revision() string {
	digest := sha1.New()
	writeField := func(value string) {
		digest.Write([]byte(strconv.Itoa(len(value))))
		digest.Write([]byte{':'})
		digest.Write([]byte(value))
	}
	writeField(p.branch.Branch)
	writeField(p.branch.HeadOID)
	writeField(p.branch.Upstream)
	writeField(strconv.Itoa(p.branch.Ahead))
	writeField(strconv.Itoa(p.branch.Behind))
	for _, entry := range p.entries {
		writeField(string(entry.Area))
		writeField(entry.Code)
		writeField(entry.Path)
		writeField(entry.OldPath)
	}
	sum := digest.Sum(nil)
	return "v1:" + hex.EncodeToString(sum)[:16]
}
