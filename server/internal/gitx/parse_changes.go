package gitx

import (
	"sort"
	"strings"
)

// rawChange is one record of `git diff --raw -z`.
type rawChange struct {
	status  ChangeStatus
	path    string
	oldPath string
	newMode string
}

// parseRawZ parses `git diff --raw -z --no-abbrev` output. Record layout:
// ":oldMode newMode oldSha newSha STATUS\0path\0" or, for renames,
// "...\0oldPath\0newPath\0".
func parseRawZ(output string) []rawChange {
	fields := strings.Split(output, "\x00")
	changes := make([]rawChange, 0, len(fields))
	for i := 0; i < len(fields); i++ {
		record := fields[i]
		if record == "" || record[0] != ':' {
			continue
		}
		parts := strings.Split(record[1:], " ")
		if len(parts) < 5 || parts[4] == "" {
			continue
		}
		code := parts[4][0]
		if code == 'R' {
			if i+2 >= len(fields) {
				continue
			}
			oldPath, newPath := fields[i+1], fields[i+2]
			i += 2
			if oldPath == "" || newPath == "" {
				continue
			}
			changes = append(changes, rawChange{
				status: ChangeRenamed, path: newPath, oldPath: oldPath, newMode: parts[1],
			})
			continue
		}
		if i+1 >= len(fields) {
			continue
		}
		path := fields[i+1]
		i++
		if path == "" {
			continue
		}
		status, ok := changeStatusForRawCode(code)
		if !ok {
			continue
		}
		changes = append(changes, rawChange{status: status, path: path, newMode: parts[1]})
	}
	return changes
}

func changeStatusForRawCode(code byte) (ChangeStatus, bool) {
	switch code {
	case 'M':
		return ChangeModified, true
	case 'A':
		return ChangeAdded, true
	case 'D':
		return ChangeDeleted, true
	case 'R':
		return ChangeRenamed, true
	case 'T':
		return ChangeModified, true
	case 'C':
		return ChangeAdded, true
	default:
		return "", false
	}
}

var conflictPairs = map[string]StatusArea{
	"DD": AreaConflicted, "AU": AreaConflicted, "UD": AreaConflicted,
	"UA": AreaConflicted, "DU": AreaConflicted, "AA": AreaConflicted,
	"UU": AreaConflicted,
}

// parseStatusV1Z parses `git status --porcelain=v1 -z` into areas by path.
// In v1 -z a rename record is newPath\0oldPath.
func parseStatusV1Z(output string) map[string]StatusArea {
	areas := make(map[string]StatusArea)
	fields := strings.Split(output, "\x00")
	for i := 0; i < len(fields); i++ {
		record := fields[i]
		if len(record) < 3 {
			continue
		}
		indexCode, worktreeCode := record[0], record[1]
		path := record[3:]
		if path == "" {
			continue
		}
		if indexCode == 'R' || indexCode == 'C' {
			if i+1 < len(fields) {
				i++ // consume the origin path; raw diff supplies oldPath
			}
		}
		if _, conflicted := conflictPairs[record[:2]]; conflicted {
			areas[path] = AreaConflicted
			continue
		}
		switch {
		case indexCode == '?' || worktreeCode == '?':
			areas[path] = AreaUntracked
		case indexCode != ' ' && worktreeCode != ' ':
			areas[path] = AreaBoth
		case indexCode != ' ':
			areas[path] = AreaStaged
		default:
			areas[path] = AreaUnstaged
		}
	}
	return areas
}

// parseOthersZ parses `git ls-files --others --exclude-standard -z`.
func parseOthersZ(output string) []string {
	fields := strings.Split(output, "\x00")
	paths := make([]string, 0, len(fields))
	for _, field := range fields {
		if field != "" && !internalTempPath(field) {
			paths = append(paths, field)
		}
	}
	return paths
}

// parseNameStatusZ parses `git diff --name-status -z` output.
func parseNameStatusZ(output string) []RangeFile {
	fields := strings.Split(output, "\x00")
	files := make([]RangeFile, 0, len(fields))
	for i := 0; i < len(fields); i++ {
		status := fields[i]
		if status == "" {
			continue
		}
		code := status[0]
		switch code {
		case 'R', 'C':
			if i+2 >= len(fields) {
				return files
			}
			oldPath, newPath := fields[i+1], fields[i+2]
			i += 2
			if oldPath == "" || newPath == "" {
				continue
			}
			mapped := ChangeRenamed
			if code == 'C' {
				mapped = ChangeCopied
			}
			files = append(files, RangeFile{Path: newPath, OldPath: oldPath, Status: mapped})
		default:
			if i+1 >= len(fields) {
				return files
			}
			path := fields[i+1]
			i++
			if path == "" {
				continue
			}
			mapped, ok := changeStatusForNameCode(code)
			if !ok {
				continue
			}
			files = append(files, RangeFile{Path: path, Status: mapped})
		}
	}
	return files
}

func changeStatusForNameCode(code byte) (ChangeStatus, bool) {
	switch code {
	case 'A':
		return ChangeAdded, true
	case 'D':
		return ChangeDeleted, true
	case 'R':
		return ChangeRenamed, true
	case 'C':
		return ChangeCopied, true
	case 'M', 'T':
		return ChangeModified, true
	default:
		return "", false
	}
}

// attachNumstat merges numstat counts into files keyed by path.
func attachNumstat(files []RangeFile, stats map[string]numstat) {
	for i := range files {
		if stat, ok := stats[files[i].Path]; ok {
			files[i].Additions = stat.additions
			files[i].Deletions = stat.deletions
			files[i].Binary = stat.binary
		}
	}
}

// sortChangeFiles orders files by path bytes (locale-independent).
func sortChangeFiles(files []ChangeFile) {
	sort.SliceStable(files, func(i, j int) bool { return files[i].Path < files[j].Path })
}

// countNonEmptyLines counts non-empty lines.
func countNonEmptyLines(text string) int {
	count := 0
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}
