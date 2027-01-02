package botcli

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"golang.org/x/text/unicode/norm"
)

type cliLayoutFolder struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	Icon string   `json:"icon,omitempty"`
	Keys []string `json:"keys"`
}

type cliLayout struct {
	Version int               `json:"version"`
	Folders []cliLayoutFolder `json:"folders"`
	Root    []string          `json:"root"`
}

type cliLayoutItem struct {
	Key        string `json:"key"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	HostID     string `json:"hostId"`
	HostName   string `json:"hostName"`
	HostOnline bool   `json:"hostOnline"`
	BotID      string `json:"botId"`
	GroupID    string `json:"groupId"`
	Missing    bool   `json:"missing"`
}

type cliLayoutView struct {
	Layout        cliLayout       `json:"layout"`
	Revision      int64           `json:"revision"`
	UpdatedAt     string          `json:"updatedAt,omitempty"`
	Items         []cliLayoutItem `json:"items"`
	Unplaced      []string        `json:"unplaced"`
	EffectiveRoot []string        `json:"effectiveRoot"`
}

func runLayout(cfg config, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing layout command (try `icodectl layout show`)")
		return 2
	}
	switch args[0] {
	case "show":
		return runLayoutShow(cfg, args[1:], stdout, stderr)
	case "move":
		return runLayoutMove(cfg, args[1:], stdout, stderr)
	case "folder":
		return runLayoutFolder(cfg, args[1:], stdout, stderr)
	case "help", "--help", "-h":
		printLayoutUsage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown layout command %q\n", args[0])
		return 2
	}
}

func printLayoutUsage(w io.Writer) {
	fmt.Fprint(w, `usage: icodectl layout <command> [options]

commands:
  icodectl layout show [--json]      Show the effective Bots sidebar layout
  icodectl layout move <bot|group> --folder <name|root> [--after <ref> | --before <ref> | --first | --last]
                                     Move a bot or group chat into a folder or to the root
  icodectl layout folder create <name> [--icon <icon>]
                                     Create a folder (appended to the end of the root)
  icodectl layout folder rename <old> <new>
                                     Rename a folder
  icodectl layout folder icon <name> <icon>
                                     Set or clear a folder icon (default or empty clears)
  icodectl layout folder move <name> [--after <ref> | --before <ref> | --first | --last]
                                     Move a folder within the root order
  icodectl layout folder delete <name>
                                     Delete a folder; its members return to root in place

Bots and group chats can be referenced by display name, <hostId>/<botId>, or layout key.
Folders are referenced by name (or id). --after/--before refs must run in the target
container; in the root a ref may be a folder name, folder:<name>, a bot, or a group chat.
`)
}

func newLayoutOpID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "cop_layout"
	}
	return "cop_" + hex.EncodeToString(buf)
}

func fetchLayoutView(c *client) (cliLayoutView, error) {
	var view cliLayoutView
	err := c.call(context.Background(), http.MethodGet, "/v1/bot/workbench/layout", nil, &view, defaultTimeout)
	return view, err
}

type layoutResolver struct {
	view    cliLayoutView
	items   map[string]cliLayoutItem
	order   []string
	folders []cliLayoutFolder
	byID    map[string]cliLayoutFolder
}

func newLayoutResolver(view cliLayoutView) *layoutResolver {
	resolver := &layoutResolver{
		view: view, items: make(map[string]cliLayoutItem),
		order:   make([]string, 0, len(view.Items)),
		folders: view.Layout.Folders, byID: make(map[string]cliLayoutFolder),
	}
	for _, item := range view.Items {
		if item.Key == "" {
			continue
		}
		if _, seen := resolver.items[item.Key]; seen {
			continue
		}
		resolver.items[item.Key] = item
		resolver.order = append(resolver.order, item.Key)
	}
	for _, folder := range view.Layout.Folders {
		resolver.byID[folder.ID] = folder
	}
	return resolver
}

func normalizeLayoutName(name string) string {
	return strings.ToLower(norm.NFKC.String(strings.TrimSpace(name)))
}

func (r *layoutResolver) itemLabel(item cliLayoutItem) string {
	if item.Missing || strings.TrimSpace(item.Name) == "" {
		label := item.Key
		if item.HostOnline {
			return label + " [unknown]"
		}
		return label + " [offline/unresolved]"
	}
	switch item.Kind {
	case "group":
		return fmt.Sprintf("%s (%s)", item.Name, item.Key)
	default:
		return fmt.Sprintf("%s (%s/%s)", item.Name, item.HostID, item.BotID)
	}
}

func (r *layoutResolver) keyLabel(key string) string {
	if item, ok := r.items[key]; ok {
		return r.itemLabel(item)
	}
	return key
}

func (r *layoutResolver) candidateLines(matches []cliLayoutItem) string {
	lines := make([]string, 0, len(matches))
	for _, item := range matches {
		ref := item.Key
		if item.Kind == "bot" && item.HostID != "" && item.BotID != "" {
			ref = item.HostID + "/" + item.BotID
		}
		lines = append(lines, fmt.Sprintf("  %s  %s  (%s)", ref, item.Name, item.Kind))
	}
	return strings.Join(lines, "\n")
}

func (r *layoutResolver) resolveItemRef(token string) (string, error) {
	original := strings.TrimSpace(token)
	if original == "" {
		return "", &usageError{msg: "a bot or group reference is required"}
	}
	if strings.HasPrefix(original, "folder:") {
		return "", &usageError{msg: fmt.Sprintf("%q is a folder slot, not a bot or group", original)}
	}
	if _, ok := r.items[original]; ok {
		return original, nil
	}
	if strings.Contains(original, "/") {
		parts := strings.Split(original, "/")
		if len(parts) == 2 && parts[0] != "" && parts[1] != "" {
			key := parts[0] + ":" + parts[1]
			if item, ok := r.items[key]; ok {
				return item.Key, nil
			}
			for _, key := range r.order {
				item := r.items[key]
				if item.Kind == "bot" && item.HostID == parts[0] && item.BotID == parts[1] {
					return item.Key, nil
				}
			}
			return key, nil
		}
		return "", &usageError{msg: fmt.Sprintf("invalid bot reference %q (use <hostId>/<botId>)", original)}
	}

	nameToken := strings.TrimPrefix(original, "@")
	normalized := normalizeLayoutName(nameToken)
	var matches []cliLayoutItem
	for _, key := range r.order {
		item := r.items[key]
		if item.Missing || strings.TrimSpace(item.Name) == "" {
			continue
		}
		if normalizeLayoutName(item.Name) == normalized {
			matches = append(matches, item)
		}
	}
	if len(matches) == 1 {
		return matches[0].Key, nil
	}
	if len(matches) > 1 {
		return "", fmt.Errorf("multiple bots or group chats match %q; use a specific reference:\n%s",
			original, r.candidateLines(matches))
	}

	// Also accept a unique bare id for convenience.
	var idMatches []cliLayoutItem
	for _, key := range r.order {
		item := r.items[key]
		if item.Kind == "group" && item.GroupID == nameToken {
			idMatches = append(idMatches, item)
		} else if item.Kind == "bot" && item.BotID == nameToken {
			idMatches = append(idMatches, item)
		}
	}
	if len(idMatches) == 1 {
		return idMatches[0].Key, nil
	}
	if len(idMatches) > 1 {
		return "", fmt.Errorf("multiple bots or group chats have id %q; use a specific reference:\n%s",
			original, r.candidateLines(idMatches))
	}

	if strings.HasPrefix(original, "group:") {
		parts := strings.Split(original, ":")
		if len(parts) == 3 && parts[1] != "" && parts[2] != "" {
			return original, nil
		}
	}
	if parts := strings.Split(original, ":"); len(parts) == 2 && parts[0] != "" && parts[1] != "" {
		return original, nil
	}
	return "", fmt.Errorf("bot or group not found: %s", token)
}

func (r *layoutResolver) resolveFolderRef(token string) (cliLayoutFolder, error) {
	original := strings.TrimSpace(token)
	if original == "" {
		return cliLayoutFolder{}, &usageError{msg: "a folder name is required"}
	}
	if folder, ok := r.byID[original]; ok {
		return folder, nil
	}
	rest := strings.TrimPrefix(original, "folder:")
	if folder, ok := r.byID[rest]; ok {
		return folder, nil
	}
	normalized := normalizeLayoutName(rest)
	for _, folder := range r.view.Layout.Folders {
		if normalizeLayoutName(folder.Name) == normalized {
			return folder, nil
		}
	}
	names := make([]string, 0, len(r.view.Layout.Folders))
	for _, folder := range r.view.Layout.Folders {
		names = append(names, fmt.Sprintf("%q", folder.Name))
	}
	if len(names) == 0 {
		return cliLayoutFolder{}, fmt.Errorf("folder not found: %s (no folders exist yet)", original)
	}
	return cliLayoutFolder{}, fmt.Errorf("folder not found: %s (folders: %s)", original, strings.Join(names, ", "))
}

func (r *layoutResolver) resolveRootRef(token string) (string, error) {
	original := strings.TrimSpace(token)
	if original == "" {
		return "", &usageError{msg: "a placement reference is required"}
	}
	rootContains := func(entry string) bool {
		for _, candidate := range r.view.EffectiveRoot {
			if candidate == entry {
				return true
			}
		}
		return false
	}
	for _, entry := range r.view.EffectiveRoot {
		if entry == original {
			return entry, nil
		}
	}
	if strings.HasPrefix(original, "folder:") {
		folder, err := r.resolveFolderRef(original)
		if err != nil {
			return "", err
		}
		slot := "folder:" + folder.ID
		if !rootContains(slot) {
			return "", fmt.Errorf("folder %q is not in the root", folder.Name)
		}
		return slot, nil
	}
	for _, folder := range r.view.Layout.Folders {
		if normalizeLayoutName(folder.Name) == normalizeLayoutName(original) {
			slot := "folder:" + folder.ID
			if !rootContains(slot) {
				return "", fmt.Errorf("folder %q is not in the root", folder.Name)
			}
			return slot, nil
		}
	}
	key, err := r.resolveItemRef(original)
	if err != nil {
		return "", err
	}
	if rootContains(key) {
		return key, nil
	}
	if folderID, folder := r.folderContainingKey(key); folderID != "" {
		return "", fmt.Errorf("%s is inside folder %q, not in the root", r.keyLabel(key), folder)
	}
	return "", fmt.Errorf("placement reference %q is not in the root", original)
}

func (r *layoutResolver) folderContainingKey(key string) (string, string) {
	for _, folder := range r.view.Layout.Folders {
		for _, member := range folder.Keys {
			if member == key {
				return folder.ID, folder.Name
			}
		}
	}
	return "", ""
}

func (r *layoutResolver) folderName(folderID string) string {
	if folder, ok := r.byID[folderID]; ok {
		return folder.Name
	}
	return folderID
}

func (r *layoutResolver) materializeUnplacedOps() []map[string]any {
	ops := make([]map[string]any, 0, len(r.view.Unplaced))
	for _, key := range r.view.Unplaced {
		ops = append(ops, map[string]any{
			"type":      "move_key",
			"key":       key,
			"target":    map[string]any{"kind": "root"},
			"placement": map[string]any{"kind": "last"},
		})
	}
	return ops
}

func layoutPlacementBody(kind, ref string) map[string]any {
	placement := map[string]any{"kind": kind}
	if (kind == "before" || kind == "after") && ref != "" {
		placement["ref"] = ref
	}
	return placement
}

func postLayoutOps(c *client, baseRevision int64, ops []map[string]any, mainOpID string) (cliLayoutView, error) {
	withIDs := make([]map[string]any, 0, len(ops))
	for index, op := range ops {
		copied := make(map[string]any, len(op)+1)
		for key, value := range op {
			copied[key] = value
		}
		opID := mainOpID
		if index != len(ops)-1 {
			opID = fmt.Sprintf("%s:pre:%d", mainOpID, index)
		}
		if opID != "" {
			copied["opId"] = opID
		}
		withIDs = append(withIDs, copied)
	}
	var body map[string]any
	if len(withIDs) == 1 {
		body = map[string]any{"baseRevision": baseRevision, "op": withIDs[0]}
	} else {
		body = map[string]any{"baseRevision": baseRevision, "ops": withIDs}
	}
	var response cliLayoutView
	err := c.call(context.Background(), http.MethodPost, "/v1/bot/workbench/layout/ops",
		body, &response, defaultTimeout)
	return response, err
}

func isLayoutConflict(err error) bool {
	var apiErr *apiError
	return errors.As(err, &apiErr) && apiErr.Status == http.StatusConflict
}

type layoutAttempt func(view cliLayoutView) (ops []map[string]any, summary string, err error)

// runLayoutMutation fetches the resolved layout, builds the op(s), and posts
// them. A revision conflict refreshes and retries once before failing.
func runLayoutMutation(
	cfg config, stdout, stderr io.Writer, asJSON bool, attempt layoutAttempt,
) int {
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response cliLayoutView
	var summary string
	for try := 0; try < 2; try++ {
		view, err := fetchLayoutView(c)
		if err != nil {
			return fail(stderr, err)
		}
		ops, nextSummary, err := attempt(view)
		if err != nil {
			if isUsageError(err) {
				fmt.Fprintln(stderr, "icodectl:", err)
				return 2
			}
			return fail(stderr, err)
		}
		response, err = postLayoutOps(c, view.Revision, ops, newLayoutOpID())
		if err == nil {
			summary = nextSummary
			break
		}
		if isLayoutConflict(err) && try == 0 {
			continue
		}
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if summary != "" {
		fmt.Fprintf(stdout, "%s (revision %d)\n", summary, response.Revision)
	}
	return 0
}

func runLayoutShow(cfg config, args []string, stdout, stderr io.Writer) int {
	asJSON := false
	for _, arg := range args {
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			fmt.Fprintln(stdout, "usage: icodectl layout show [--json]")
			return 0
		default:
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		}
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	view, err := fetchLayoutView(c)
	if err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, view); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printLayoutView(stdout, newLayoutResolver(view))
	return 0
}

func printLayoutView(out io.Writer, resolver *layoutResolver) {
	view := resolver.view
	fmt.Fprintf(out, "Bots sidebar layout (revision %d)\n", view.Revision)
	if len(view.Layout.Root) == 0 && len(view.Unplaced) == 0 {
		fmt.Fprintln(out, "Root: (empty)")
	} else {
		fmt.Fprintln(out, "Root:")
		unplaced := make(map[string]bool, len(view.Unplaced))
		for _, key := range view.Unplaced {
			unplaced[key] = true
		}
		for _, entry := range view.EffectiveRoot {
			if strings.HasPrefix(entry, "folder:") {
				folderID := strings.TrimPrefix(entry, "folder:")
				folder, ok := resolver.byID[folderID]
				if !ok {
					fmt.Fprintf(out, "  - [folder] %s (missing folder)\n", folderID)
					continue
				}
				header := fmt.Sprintf("  - [folder] %s (id %s", folder.Name, folder.ID)
				if folder.Icon != "" {
					header += ", icon " + folder.Icon
				}
				header += ")"
				fmt.Fprintln(out, header)
				for _, key := range folder.Keys {
					fmt.Fprintf(out, "      - %s\n", resolver.keyLabel(key))
				}
				if len(folder.Keys) == 0 {
					fmt.Fprintln(out, "      (empty)")
				}
				continue
			}
			line := fmt.Sprintf("  - %s", resolver.keyLabel(entry))
			if unplaced[entry] {
				line += " [unplaced]"
			}
			fmt.Fprintln(out, line)
		}
	}
	if len(view.Unplaced) > 0 {
		fmt.Fprintln(out, "Unplaced known rows (appended to root in this order):")
		for _, key := range view.Unplaced {
			fmt.Fprintf(out, "  - %s\n", resolver.keyLabel(key))
		}
	}
}

type layoutMoveOptions struct {
	ref       string
	folder    string
	placement string
	placeRef  string
	asJSON    bool
}

func parseLayoutPlacementFlags(args []string) (*layoutMoveOptions, error) {
	options := &layoutMoveOptions{placement: "last"}
	placementSet := false
	setPlacement := func(kind string) error {
		if placementSet {
			return &usageError{msg: "use only one of --after, --before, --first, or --last"}
		}
		options.placement = kind
		placementSet = true
		return nil
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			options.asJSON = true
		case arg == "-h" || arg == "--help":
			return nil, errHelpShown
		case isFlag(arg, "--folder"):
			value, _, ok := takeFlagValue(args, &index, arg, "--folder")
			if !ok {
				return nil, &usageError{msg: "--folder requires a value"}
			}
			options.folder = value
		case isFlag(arg, "--after") || isFlag(arg, "--before"):
			flagName := "--after"
			if isFlag(arg, "--before") {
				flagName = "--before"
			}
			value, _, ok := takeFlagValue(args, &index, arg, flagName)
			if !ok {
				return nil, &usageError{msg: flagName + " requires a value"}
			}
			kind := strings.TrimPrefix(flagName, "--")
			if err := setPlacement(kind); err != nil {
				return nil, err
			}
			options.placeRef = value
		case arg == "--first":
			if err := setPlacement("first"); err != nil {
				return nil, err
			}
		case arg == "--last":
			if err := setPlacement("last"); err != nil {
				return nil, err
			}
		case strings.HasPrefix(arg, "-"):
			return nil, &usageError{msg: fmt.Sprintf("unknown option %q", arg)}
		default:
			if options.ref != "" {
				return nil, &usageError{msg: "only one bot or group can be moved at a time"}
			}
			options.ref = strings.TrimSpace(arg)
		}
	}
	return options, nil
}

var errHelpShown = errors.New("help shown")

func runLayoutMove(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl layout move <bot|group> --folder <name|root> [--after <ref> | --before <ref> | --first | --last] [--json]")
	}
	options, err := parseLayoutPlacementFlags(args)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			usage(stdout)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if options.ref == "" || strings.TrimSpace(options.folder) == "" {
		usage(stderr)
		return 2
	}
	return runLayoutMutation(cfg, stdout, stderr, options.asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		key, err := resolver.resolveItemRef(options.ref)
		if err != nil {
			return nil, "", err
		}
		if (options.placement == "before" || options.placement == "after") && options.ref == options.placeRef {
			return nil, "", &usageError{msg: "cannot place a row relative to itself"}
		}
		var ops []map[string]any
		var target map[string]any
		var targetLabel string
		var refKey string
		var refLabel string
		toRoot := strings.EqualFold(strings.TrimSpace(options.folder), "root")
		if toRoot {
			target = map[string]any{"kind": "root"}
			targetLabel = "root"
			ops = append(ops, resolver.materializeUnplacedOps()...)
			if options.placement == "before" || options.placement == "after" {
				refKey, err = resolver.resolveRootRef(options.placeRef)
				if err != nil {
					return nil, "", err
				}
				refLabel = resolver.keyLabel(refKey)
			}
		} else {
			folder, err := resolver.resolveFolderRef(options.folder)
			if err != nil {
				return nil, "", err
			}
			target = map[string]any{"kind": "folder", "folderId": folder.ID}
			targetLabel = fmt.Sprintf("folder %q", folder.Name)
			if options.placement == "before" || options.placement == "after" {
				refKey, err = resolver.resolveItemRef(options.placeRef)
				if err != nil {
					return nil, "", err
				}
				found := false
				for _, member := range folder.Keys {
					if member == refKey {
						found = true
						break
					}
				}
				if !found {
					return nil, "", fmt.Errorf("%s is not in folder %q", resolver.keyLabel(refKey), folder.Name)
				}
				refLabel = resolver.keyLabel(refKey)
			}
		}
		if refKey != "" && refKey == key {
			return nil, "", &usageError{msg: "cannot place a row relative to itself"}
		}
		op := map[string]any{
			"type": "move_key", "key": key, "target": target,
			"placement": layoutPlacementBody(options.placement, refKey),
		}
		ops = append(ops, op)
		name := resolver.keyLabel(key)
		position := ""
		switch options.placement {
		case "first":
			position = "at the start of " + targetLabel
		case "last":
			position = "at the end of " + targetLabel
		case "before":
			position = fmt.Sprintf("before %s in %s", refLabel, targetLabel)
		case "after":
			position = fmt.Sprintf("after %s in %s", refLabel, targetLabel)
		}
		return ops, fmt.Sprintf("Moved %s %s.", name, position), nil
	})
}

func runLayoutFolder(cfg config, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing layout folder command (try `icodectl layout folder --help`)")
		return 2
	}
	switch args[0] {
	case "create":
		return runLayoutFolderCreate(cfg, args[1:], stdout, stderr)
	case "rename":
		return runLayoutFolderRename(cfg, args[1:], stdout, stderr)
	case "icon":
		return runLayoutFolderIcon(cfg, args[1:], stdout, stderr)
	case "move":
		return runLayoutFolderMove(cfg, args[1:], stdout, stderr)
	case "delete":
		return runLayoutFolderDelete(cfg, args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl layout folder <create|rename|icon|move|delete> ...")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown layout folder command %q\n", args[0])
		return 2
	}
}

func parseFolderPositionals(args []string, flagsWithValue map[string]bool, boolFlags map[string]bool) ([]string, map[string]string, bool, error) {
	positionals := make([]string, 0)
	values := make(map[string]string)
	asJSON := false
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			return nil, nil, false, errHelpShown
		case strings.HasPrefix(arg, "-"):
			matched := false
			for flagName := range flagsWithValue {
				value, belongs, ok := takeFlagValue(args, &index, arg, flagName)
				if !belongs {
					continue
				}
				if !ok {
					return nil, nil, false, &usageError{msg: flagName + " requires a value"}
				}
				values[flagName] = value
				matched = true
				break
			}
			if matched {
				continue
			}
			for flagName := range boolFlags {
				if arg == flagName {
					values[flagName] = "true"
					matched = true
					break
				}
			}
			if !matched {
				return nil, nil, false, &usageError{msg: fmt.Sprintf("unknown option %q", arg)}
			}
		default:
			positionals = append(positionals, arg)
		}
	}
	return positionals, values, asJSON, nil
}

func printLayoutFolderHelp(stderr io.Writer, usage string) int {
	fmt.Fprintln(stderr, "icodectl:", usage)
	return 2
}

func normalizeLayoutIcon(value string) string {
	if strings.EqualFold(strings.TrimSpace(value), "default") {
		return ""
	}
	return value
}

func runLayoutFolderCreate(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := "usage: icodectl layout folder create <name> [--icon <icon>] [--json]"
	positionals, values, asJSON, err := parseFolderPositionals(args,
		map[string]bool{"--icon": true}, nil)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			fmt.Fprintln(stdout, usage)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if len(positionals) != 1 || strings.TrimSpace(positionals[0]) == "" {
		return printLayoutFolderHelp(stderr, usage)
	}
	name := strings.TrimSpace(positionals[0])
	icon := ""
	if raw, ok := values["--icon"]; ok {
		icon = normalizeLayoutIcon(raw)
	}
	return runLayoutMutation(cfg, stdout, stderr, asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		ops := append([]map[string]any{}, resolver.materializeUnplacedOps()...)
		op := map[string]any{"type": "create_folder", "name": name}
		if icon != "" {
			op["icon"] = icon
		}
		ops = append(ops, op)
		return ops, fmt.Sprintf("Created folder %q.", name), nil
	})
}

func runLayoutFolderRename(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := "usage: icodectl layout folder rename <old> <new> [--json]"
	positionals, _, asJSON, err := parseFolderPositionals(args, nil, nil)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			fmt.Fprintln(stdout, usage)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if len(positionals) != 2 || strings.TrimSpace(positionals[1]) == "" {
		return printLayoutFolderHelp(stderr, usage)
	}
	oldName := positionals[0]
	newName := strings.TrimSpace(positionals[1])
	return runLayoutMutation(cfg, stdout, stderr, asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		folder, err := resolver.resolveFolderRef(oldName)
		if err != nil {
			return nil, "", err
		}
		op := map[string]any{"type": "rename_folder", "folderId": folder.ID, "name": newName}
		return []map[string]any{op}, fmt.Sprintf("Renamed folder %q to %q.", folder.Name, newName), nil
	})
}

func runLayoutFolderIcon(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := "usage: icodectl layout folder icon <name> <icon> [--json]"
	positionals, values, asJSON, err := parseFolderPositionals(args,
		map[string]bool{"--icon": true}, nil)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			fmt.Fprintln(stdout, usage)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	iconFlag, haveIconFlag := values["--icon"]
	var name, icon string
	switch {
	case len(positionals) == 2:
		name, icon = positionals[0], positionals[1]
		if haveIconFlag {
			return printLayoutFolderHelp(stderr, usage)
		}
	case len(positionals) == 1 && haveIconFlag:
		name, icon = positionals[0], iconFlag
	default:
		return printLayoutFolderHelp(stderr, usage)
	}
	if strings.TrimSpace(name) == "" {
		return printLayoutFolderHelp(stderr, usage)
	}
	icon = normalizeLayoutIcon(icon)
	return runLayoutMutation(cfg, stdout, stderr, asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		folder, err := resolver.resolveFolderRef(name)
		if err != nil {
			return nil, "", err
		}
		op := map[string]any{"type": "set_folder_icon", "folderId": folder.ID, "icon": icon}
		summary := fmt.Sprintf("Cleared icon for folder %q.", folder.Name)
		if icon != "" {
			summary = fmt.Sprintf("Updated icon for folder %q to %s.", folder.Name, icon)
		}
		return []map[string]any{op}, summary, nil
	})
}

func runLayoutFolderMove(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl layout folder move <name> [--after <ref> | --before <ref> | --first | --last] [--json]")
	}
	options, err := parseLayoutPlacementFlags(args)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			usage(stdout)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if options.ref == "" {
		usage(stderr)
		return 2
	}
	if strings.TrimSpace(options.folder) != "" {
		fmt.Fprintln(stderr, "icodectl: folder move does not take --folder")
		return 2
	}
	return runLayoutMutation(cfg, stdout, stderr, options.asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		folder, err := resolver.resolveFolderRef(options.ref)
		if err != nil {
			return nil, "", err
		}
		ops := append([]map[string]any{}, resolver.materializeUnplacedOps()...)
		refKey := ""
		refLabel := ""
		if options.placement == "before" || options.placement == "after" {
			refKey, err = resolver.resolveRootRef(options.placeRef)
			if err != nil {
				return nil, "", err
			}
			if refKey == "folder:"+folder.ID {
				return nil, "", &usageError{msg: "cannot place a folder relative to itself"}
			}
			refLabel = resolver.keyLabel(refKey)
			if strings.HasPrefix(refKey, "folder:") {
				refLabel = fmt.Sprintf("folder %q", resolver.folderName(strings.TrimPrefix(refKey, "folder:")))
			}
		}
		op := map[string]any{
			"type": "move_folder", "folderId": folder.ID,
			"placement": layoutPlacementBody(options.placement, refKey),
		}
		ops = append(ops, op)
		position := ""
		switch options.placement {
		case "first":
			position = "at the start of the root"
		case "last":
			position = "at the end of the root"
		case "before":
			position = fmt.Sprintf("before %s in the root", refLabel)
		case "after":
			position = fmt.Sprintf("after %s in the root", refLabel)
		}
		return ops, fmt.Sprintf("Moved folder %q %s.", folder.Name, position), nil
	})
}

func runLayoutFolderDelete(cfg config, args []string, stdout, stderr io.Writer) int {
	usage := "usage: icodectl layout folder delete <name> [--json]"
	positionals, _, asJSON, err := parseFolderPositionals(args, nil, nil)
	if err != nil {
		if errors.Is(err, errHelpShown) {
			fmt.Fprintln(stdout, usage)
			return 0
		}
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if len(positionals) != 1 || strings.TrimSpace(positionals[0]) == "" {
		return printLayoutFolderHelp(stderr, usage)
	}
	name := positionals[0]
	return runLayoutMutation(cfg, stdout, stderr, asJSON, func(view cliLayoutView) ([]map[string]any, string, error) {
		resolver := newLayoutResolver(view)
		folder, err := resolver.resolveFolderRef(name)
		if err != nil {
			return nil, "", err
		}
		op := map[string]any{"type": "delete_folder", "folderId": folder.ID}
		return []map[string]any{op},
			fmt.Sprintf("Deleted folder %q; %d member(s) returned to the root in place.", folder.Name, len(folder.Keys)), nil
	})
}
