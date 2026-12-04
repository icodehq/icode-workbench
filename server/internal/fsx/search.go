package fsx

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/globx"
)

var searchSkipDirectories = map[string]bool{
	".git": true, "node_modules": true, ".venv": true, "__pycache__": true,
	"dist": true, "out": true, "build": true, ".next": true, ".turbo": true,
	"target": true,
}

// SearchOptions configures a bounded worktree text search.
type SearchOptions struct {
	Query         string
	CaseSensitive bool
	WholeWord     bool
	Regex         bool
	Include       []string
	Exclude       []string
	Limit         int
	MaxFiles      int
}

// SearchMatch is one line match. Line and Column are 1-based.
type SearchMatch struct {
	Path   string
	Line   int
	Column int
	Text   string
}

// SearchResult is one bounded search.
type SearchResult struct {
	Matches      []SearchMatch
	Truncated    bool
	Cancelled    bool
	ScannedFiles int
}

// ReplaceOptions configures literal replacement over displayed paths.
type ReplaceOptions struct {
	Query         string
	Replacement   string
	CaseSensitive bool
	WholeWord     bool
	Paths         []string
	Limit         int
}

// ReplaceFileResult is one file's replacement outcome.
type ReplaceFileResult struct {
	Path         string
	OK           bool
	Replacements int
	Code         string
	Detail       string
}

// ReplaceResult is the aggregate replacement report.
type ReplaceResult struct {
	Files        int
	Replacements int
	Results      []ReplaceFileResult
	Truncated    bool
}

const (
	searchLimitDefault = 200
	searchLimitMax     = 500
	searchFilesDefault = 4000
	searchTextRunes    = 400
)

func compileSearch(query string, caseSensitive, wholeWord, regex bool) (*regexp.Regexp, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return nil, fmt.Errorf("%w: search query is required", ErrInvalidArgument)
	}
	expression := trimmed
	if !regex {
		expression = regexp.QuoteMeta(expression)
	}
	if wholeWord {
		expression = `\b(?:` + expression + `)\b`
	}
	if !caseSensitive {
		expression = `(?i)` + expression
	}
	compiled, err := regexp.Compile(expression)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	return compiled, nil
}

// Search walks the worktree deterministically and returns bounded line matches.
func (w *Workspace) Search(ctx context.Context, opts SearchOptions) (SearchResult, error) {
	if err := w.check(); err != nil {
		return SearchResult{}, err
	}
	if ctx == nil {
		return SearchResult{}, fmt.Errorf("%w: nil context", ErrInvalidArgument)
	}
	if strings.TrimSpace(opts.Query) == "" {
		return SearchResult{}, nil
	}
	matcher, err := compileSearch(opts.Query, opts.CaseSensitive, opts.WholeWord, opts.Regex)
	if err != nil {
		return SearchResult{}, err
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = searchLimitDefault
	}
	if limit > searchLimitMax {
		limit = searchLimitMax
	}
	maxFiles := opts.MaxFiles
	if maxFiles <= 0 {
		maxFiles = searchFilesDefault
	}
	result := SearchResult{Matches: []SearchMatch{}}
	stack := []string{""}
	for len(stack) > 0 {
		if ctx.Err() != nil {
			result.Cancelled = true
			return result, nil
		}
		dir := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		listing, err := w.List(ctx, dir)
		if err != nil {
			continue
		}
		children := make([]string, 0)
		for _, entry := range listing.Entries {
			if entry.Kind == KindDirectory {
				if !searchSkipDirectories[entry.Name] &&
					!globx.MatchAny(opts.Exclude, entry.Path, true) {
					children = append(children, entry.Path)
				}
				continue
			}
			if len(opts.Include) > 0 && !globx.MatchAny(opts.Include, entry.Path, false) {
				continue
			}
			if globx.MatchAny(opts.Exclude, entry.Path, true) {
				continue
			}
			if result.ScannedFiles >= maxFiles {
				result.Truncated = true
				return result, nil
			}
			content, err := w.Read(ctx, entry.Path)
			if err != nil || content.Binary || content.TooLarge {
				continue
			}
			result.ScannedFiles += 1
			lines := strings.Split(string(content.Data), "\n")
			for index, line := range lines {
				location := matcher.FindStringIndex(line)
				if location == nil {
					continue
				}
				column := utf8.RuneCountInString(line[:location[0]]) + 1
				text := []rune(strings.TrimRight(line, " \t\r"))
				if len(text) > searchTextRunes {
					text = text[:searchTextRunes]
				}
				result.Matches = append(result.Matches, SearchMatch{
					Path: entry.Path, Line: index + 1, Column: column, Text: string(text),
				})
				if len(result.Matches) >= limit {
					result.Truncated = true
					return result, nil
				}
			}
		}
		// Push children in reverse so the sorted listing is visited in order.
		for index := len(children) - 1; index >= 0; index -= 1 {
			stack = append(stack, children[index])
		}
	}
	return result, nil
}

// Replace performs literal replacements over the given paths. Regex replace is
// intentionally unsupported, matching the desktop client.
func (w *Workspace) Replace(ctx context.Context, opts ReplaceOptions) (ReplaceResult, error) {
	if err := w.check(); err != nil {
		return ReplaceResult{}, err
	}
	if ctx == nil {
		return ReplaceResult{}, fmt.Errorf("%w: nil context", ErrInvalidArgument)
	}
	if strings.TrimSpace(opts.Query) == "" {
		return ReplaceResult{}, fmt.Errorf("%w: query is required", ErrInvalidArgument)
	}
	matcher, err := compileSearch(opts.Query, opts.CaseSensitive, opts.WholeWord, false)
	if err != nil {
		return ReplaceResult{}, err
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = searchFilesDefault
	}
	if limit > searchFilesDefault {
		limit = searchFilesDefault
	}
	paths := opts.Paths
	if len(paths) == 0 {
		found, err := w.Search(ctx, SearchOptions{Query: opts.Query, CaseSensitive: opts.CaseSensitive})
		if err != nil {
			return ReplaceResult{}, err
		}
		seen := map[string]bool{}
		for _, match := range found.Matches {
			if !seen[match.Path] {
				seen[match.Path] = true
				paths = append(paths, match.Path)
			}
		}
	}
	result := ReplaceResult{Results: []ReplaceFileResult{}}
	for index, path := range paths {
		if index >= limit {
			result.Truncated = true
			break
		}
		if ctx.Err() != nil {
			break
		}
		fileResult := ReplaceFileResult{Path: path}
		content, err := w.Read(ctx, path)
		if err != nil {
			fileResult.Code = "unreadable"
			fileResult.Detail = err.Error()
			result.Results = append(result.Results, fileResult)
			continue
		}
		if content.Binary {
			fileResult.Code = "binary"
			fileResult.Detail = "The file is binary."
			result.Results = append(result.Results, fileResult)
			continue
		}
		if content.TooLarge {
			fileResult.Code = "file_too_large"
			fileResult.Detail = "The file is too large to replace."
			result.Results = append(result.Results, fileResult)
			continue
		}
		matches := matcher.FindAllStringIndex(string(content.Data), -1)
		if len(matches) == 0 {
			fileResult.OK = true
			result.Files += 1
			result.Results = append(result.Results, fileResult)
			continue
		}
		replaced := matcher.ReplaceAllLiteralString(string(content.Data), opts.Replacement)
		_, err = w.Write(ctx, path, []byte(replaced), WriteOptions{
			Precondition: WriteMatch,
			ExpectedETag: content.ETag,
		})
		if err != nil {
			var conflict *ConflictError
			if errors.As(err, &conflict) {
				fileResult.Code = "changed_on_disk"
			} else {
				fileResult.Code = "write_failed"
			}
			fileResult.Detail = err.Error()
			result.Results = append(result.Results, fileResult)
			continue
		}
		fileResult.OK = true
		fileResult.Replacements = len(matches)
		result.Files += 1
		result.Replacements += len(matches)
		result.Results = append(result.Results, fileResult)
	}
	return result, nil
}
