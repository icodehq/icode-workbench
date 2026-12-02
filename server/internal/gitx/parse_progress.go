package gitx

import (
	"bytes"
	"regexp"
	"strconv"
	"strings"
)

const (
	maxProgressLine    = 4096
	maxProgressPending = 8192
	maxProgressDetail  = 300
)

// Progress is a parsed clone/fetch/push progress event.
type Progress struct {
	Phase        string
	Percent      *int
	Detail       string
	ObjectsDone  *int
	ObjectsTotal *int
}

// ProgressFunc receives progress events from the stderr copy goroutine.
type ProgressFunc func(Progress)

var (
	progressPercentPattern = regexp.MustCompile(`(\d{1,3})%`)
	progressObjectsPattern = regexp.MustCompile(`\((\d+)/(\d+)\)`)
)

// parseProgressLine maps one Git progress line to an event.
func parseProgressLine(raw string) (Progress, bool) {
	line := strings.TrimSpace(redactCredentials(raw))
	switch {
	case strings.HasPrefix(line, "Cloning into "):
		return Progress{Phase: "starting", Detail: detailOfLine(line)}, true
	case strings.HasPrefix(line, "remote: Enumerating objects:"):
		progress := Progress{Phase: "enumerating", Detail: detailOfLine(line)}
		progress.ObjectsDone, progress.ObjectsTotal = objectCounts(line)
		return progress, true
	case strings.HasPrefix(line, "remote: Counting objects:"):
		return Progress{Phase: "counting", Percent: percentOf(line), Detail: detailOfLine(line)}, true
	case strings.HasPrefix(line, "remote: Compressing objects:"):
		return Progress{Phase: "compressing", Percent: percentOf(line), Detail: detailOfLine(line)}, true
	case strings.HasPrefix(line, "Receiving objects:"):
		progress := Progress{Phase: "receiving", Percent: percentOf(line), Detail: detailOfLine(line)}
		progress.ObjectsDone, progress.ObjectsTotal = objectCounts(line)
		return progress, true
	case strings.HasPrefix(line, "Resolving deltas:"):
		return Progress{Phase: "resolving", Percent: percentOf(line), Detail: detailOfLine(line)}, true
	case strings.HasPrefix(line, "Writing objects:"):
		return Progress{Phase: "writing", Percent: percentOf(line), Detail: detailOfLine(line)}, true
	case strings.HasPrefix(line, "Updating files:"), strings.HasPrefix(line, "Checking out files:"):
		return Progress{Phase: "checking-out", Percent: percentOf(line), Detail: detailOfLine(line)}, true
	}
	return Progress{}, false
}

func percentOf(line string) *int {
	match := progressPercentPattern.FindStringSubmatch(line)
	if match == nil {
		return nil
	}
	percent, err := strconv.Atoi(match[1])
	if err != nil || percent < 0 || percent > 100 {
		return nil
	}
	return &percent
}

func objectCounts(line string) (*int, *int) {
	match := progressObjectsPattern.FindStringSubmatch(line)
	if match == nil {
		return nil, nil
	}
	done, errDone := strconv.Atoi(match[1])
	total, errTotal := strconv.Atoi(match[2])
	if errDone != nil || errTotal != nil {
		return nil, nil
	}
	return &done, &total
}

func detailOfLine(line string) string {
	if len(line) > maxProgressDetail {
		return line[:maxProgressDetail]
	}
	return line
}

// progressAssembler splits stderr into lines on CR or LF, tolerates split
// UTF-8, and bounds memory for endless lines.
type progressAssembler struct {
	pending    []byte
	discarding bool
	emit       ProgressFunc
}

func newProgressAssembler(emit ProgressFunc) *progressAssembler {
	return &progressAssembler{emit: emit}
}

// Write implements execx.StreamHandlers.Stderr.
func (a *progressAssembler) Write(chunk []byte) error {
	a.pending = append(a.pending, chunk...)
	for {
		index := bytes.IndexAny(a.pending, "\r\n")
		if index < 0 {
			break
		}
		line := a.pending[:index]
		separator := a.pending[index]
		rest := a.pending[index+1:]
		if separator == '\r' && len(rest) > 0 && rest[0] == '\n' {
			rest = rest[1:]
		}
		a.pending = rest
		if a.discarding {
			a.discarding = false
			continue
		}
		if len(line) > maxProgressLine {
			continue
		}
		if progress, ok := parseProgressLine(string(line)); ok && a.emit != nil {
			a.emit(progress)
		}
	}
	if len(a.pending) > maxProgressPending {
		a.pending = a.pending[len(a.pending)-(maxProgressPending/2):]
		a.discarding = true
	}
	return nil
}
