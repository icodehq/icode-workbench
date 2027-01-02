package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/text/unicode/norm"
)

// Workbench Bots sidebar layout. Folders hold bot keys (`<hostId>:<botId>`) and
// group room keys (`group:<hostId>:<groupId>`). Root is one ordered list of
// folder slots (`folder:<folderId>`) and loose keys. Per-client folded state is
// intentionally not part of the server model.
const (
	workbenchLayoutVersion = 1
	workbenchLayoutOwnerID = "owner"
	folderSlotPrefix       = "folder:"
)

type WorkbenchFolder struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	Icon string   `json:"icon,omitempty"`
	Keys []string `json:"keys"`
}

type WorkbenchLayout struct {
	Version int               `json:"version"`
	Folders []WorkbenchFolder `json:"folders"`
	Root    []string          `json:"root"`
}

func emptyWorkbenchLayout() WorkbenchLayout {
	return WorkbenchLayout{Version: workbenchLayoutVersion, Folders: []WorkbenchFolder{}, Root: []string{}}
}

func cloneWorkbenchLayout(layout WorkbenchLayout) WorkbenchLayout {
	out := WorkbenchLayout{
		Version: layout.Version,
		Folders: make([]WorkbenchFolder, 0, len(layout.Folders)),
		Root:    append([]string{}, layout.Root...),
	}
	if out.Root == nil {
		out.Root = []string{}
	}
	for _, folder := range layout.Folders {
		keys := append([]string{}, folder.Keys...)
		if keys == nil {
			keys = []string{}
		}
		out.Folders = append(out.Folders, WorkbenchFolder{
			ID: folder.ID, Name: folder.Name, Icon: folder.Icon, Keys: keys,
		})
	}
	return out
}

func isFolderSlot(key string) bool {
	return strings.HasPrefix(key, folderSlotPrefix)
}

func folderSlot(folderID string) string {
	return folderSlotPrefix + folderID
}

func folderIDFromSlot(slot string) string {
	return strings.TrimPrefix(slot, folderSlotPrefix)
}

func normalizeWorkbenchFolderName(name string) string {
	return strings.ToLower(norm.NFKC.String(strings.TrimSpace(name)))
}

// parseWorkbenchLayout parses and validates a JSON layout document. Unknown
// fields (notably per-client `folded`) are ignored. Validation matches the
// desktop `validateLayout` rules.
func parseWorkbenchLayout(data []byte) (WorkbenchLayout, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var raw any
	if err := decoder.Decode(&raw); err != nil {
		return WorkbenchLayout{}, fmt.Errorf("invalid layout JSON: %w", err)
	}
	record, ok := raw.(map[string]any)
	if !ok {
		return WorkbenchLayout{}, errors.New("layout must be an object")
	}
	return parseWorkbenchLayoutRecord(record)
}

func parseWorkbenchLayoutRecord(record map[string]any) (WorkbenchLayout, error) {
	if _, ok := record["version"]; !ok {
		return WorkbenchLayout{}, errors.New("layout.version is required")
	}
	version, ok := jsonNumberInt(record["version"])
	if !ok || version != workbenchLayoutVersion {
		return WorkbenchLayout{}, errors.New("layout.version must be 1")
	}
	rawFolders, ok := record["folders"].([]any)
	if !ok {
		return WorkbenchLayout{}, errors.New("layout.folders must be an array")
	}
	rawRoot, ok := record["root"].([]any)
	if !ok {
		return WorkbenchLayout{}, errors.New("layout.root must be an array")
	}

	folders := make([]WorkbenchFolder, 0, len(rawFolders))
	folderIDs := make(map[string]bool)
	folderNames := make(map[string]bool)
	assignedKeys := make(map[string]bool)
	for index, rawFolder := range rawFolders {
		folder, keys, err := parseWorkbenchFolder(rawFolder, index)
		if err != nil {
			return WorkbenchLayout{}, err
		}
		if folder.ID == "" {
			return WorkbenchLayout{}, fmt.Errorf("layout.folders[%d].id is required", index)
		}
		if folderIDs[folder.ID] {
			return WorkbenchLayout{}, fmt.Errorf("duplicate folder id %q", folder.ID)
		}
		normalized := normalizeWorkbenchFolderName(folder.Name)
		if normalized == "" {
			return WorkbenchLayout{}, fmt.Errorf("layout.folders[%d].name is required", index)
		}
		if folderNames[normalized] {
			return WorkbenchLayout{}, fmt.Errorf("duplicate folder name %q", folder.Name)
		}
		for _, key := range keys {
			if assignedKeys[key] {
				return WorkbenchLayout{}, fmt.Errorf("key %q appears more than once", key)
			}
			assignedKeys[key] = true
		}
		folderIDs[folder.ID] = true
		folderNames[normalized] = true
		folders = append(folders, folder)
	}

	root := make([]string, 0, len(rawRoot))
	rootSeen := make(map[string]bool)
	rootSlots := make(map[string]bool)
	for index, rawEntry := range rawRoot {
		entry, ok := rawEntry.(string)
		if !ok || entry == "" {
			return WorkbenchLayout{}, fmt.Errorf("layout.root[%d] must be a non-empty string", index)
		}
		if rootSeen[entry] {
			return WorkbenchLayout{}, fmt.Errorf("duplicate root entry %q", entry)
		}
		rootSeen[entry] = true
		if isFolderSlot(entry) {
			folderID := folderIDFromSlot(entry)
			if !folderIDs[folderID] {
				return WorkbenchLayout{}, fmt.Errorf("layout.root references unknown folder %q", folderID)
			}
			rootSlots[folderID] = true
		} else if assignedKeys[entry] {
			return WorkbenchLayout{}, fmt.Errorf("key %q appears in both root and a folder", entry)
		}
		root = append(root, entry)
	}
	for folderID := range folderIDs {
		if !rootSlots[folderID] {
			return WorkbenchLayout{}, fmt.Errorf("folder %q is missing its root slot", folderID)
		}
	}
	return WorkbenchLayout{Version: workbenchLayoutVersion, Folders: folders, Root: root}, nil
}

func jsonNumberInt(value any) (int, bool) {
	switch typed := value.(type) {
	case json.Number:
		if parsed, err := typed.Int64(); err == nil && int64(int(parsed)) == parsed {
			return int(parsed), true
		}
		parsed, err := typed.Float64()
		if err != nil || float64(int(parsed)) != parsed {
			return 0, false
		}
		return int(parsed), true
	case float64:
		parsed := int(typed)
		if float64(parsed) != typed {
			return 0, false
		}
		return parsed, true
	case int:
		return typed, true
	default:
		return 0, false
	}
}

func parseWorkbenchFolder(rawFolder any, index int) (WorkbenchFolder, []string, error) {
	record, ok := rawFolder.(map[string]any)
	if !ok {
		return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d] must be an object", index)
	}
	id, ok := record["id"].(string)
	if !ok || id == "" {
		return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d].id must be a non-empty string", index)
	}
	name, ok := record["name"].(string)
	if !ok || strings.TrimSpace(name) == "" {
		return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d].name must be a non-empty string", index)
	}
	icon := ""
	if rawIcon, present := record["icon"]; present {
		value, ok := rawIcon.(string)
		if !ok {
			return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d].icon must be a string", index)
		}
		if value != "" {
			icon = value
		}
	}
	rawKeys, ok := record["keys"].([]any)
	if !ok {
		return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d].keys must be an array", index)
	}
	keys := make([]string, 0, len(rawKeys))
	seen := make(map[string]bool)
	for keyIndex, rawKey := range rawKeys {
		key, ok := rawKey.(string)
		if !ok || key == "" || isFolderSlot(key) {
			return WorkbenchFolder{}, nil, fmt.Errorf("layout.folders[%d].keys[%d] must be a non-empty non-folder key", index, keyIndex)
		}
		if seen[key] {
			return WorkbenchFolder{}, nil, fmt.Errorf("duplicate key %q in folder %q", key, id)
		}
		seen[key] = true
		keys = append(keys, key)
	}
	return WorkbenchFolder{ID: id, Name: name, Icon: icon, Keys: keys}, keys, nil
}

// ---------------------------------------------------------------- op model

type workbenchLayoutMoveTarget struct {
	Kind     string `json:"kind"`
	FolderID string `json:"folderId,omitempty"`
}

type workbenchLayoutPlacement struct {
	Kind string `json:"kind"`
	Ref  string `json:"ref,omitempty"`
}

type workbenchLayoutOp struct {
	Type      string                     `json:"type"`
	OpID      string                     `json:"opId,omitempty"`
	Key       string                     `json:"key,omitempty"`
	FolderID  string                     `json:"folderId,omitempty"`
	Target    *workbenchLayoutMoveTarget `json:"target,omitempty"`
	Placement *workbenchLayoutPlacement  `json:"placement,omitempty"`
	Name      string                     `json:"name,omitempty"`
	Icon      *string                    `json:"icon,omitempty"`
	Keys      *[]string                  `json:"keys,omitempty"`
}

type workbenchLayoutOpOutcome struct {
	Layout          WorkbenchLayout
	Changed         bool
	Action          string
	CreatedFolderID string
	TargetKey       string
	Detail          map[string]any
}

var workbenchLayoutOpTypes = map[string]bool{
	"move_key":           true,
	"move_folder":        true,
	"create_folder":      true,
	"rename_folder":      true,
	"set_folder_icon":    true,
	"delete_folder":      true,
	"set_folder_members": true,
}

func workbenchLayoutOpAction(opType string) string {
	switch opType {
	case "move_key":
		return "workbench.layout.move_key"
	case "move_folder":
		return "workbench.layout.folder_move"
	case "create_folder":
		return "workbench.layout.folder_create"
	case "rename_folder":
		return "workbench.layout.folder_rename"
	case "set_folder_icon":
		return "workbench.layout.folder_icon"
	case "delete_folder":
		return "workbench.layout.folder_delete"
	case "set_folder_members":
		return "workbench.layout.folder_members"
	default:
		return "workbench.layout." + opType
	}
}

func workbenchLayoutEqual(a, b WorkbenchLayout) bool {
	if a.Version != b.Version || len(a.Root) != len(b.Root) || len(a.Folders) != len(b.Folders) {
		return false
	}
	for index := range a.Root {
		if a.Root[index] != b.Root[index] {
			return false
		}
	}
	for index := range a.Folders {
		left, right := a.Folders[index], b.Folders[index]
		if left.ID != right.ID || left.Name != right.Name || left.Icon != right.Icon ||
			len(left.Keys) != len(right.Keys) {
			return false
		}
		for keyIndex := range left.Keys {
			if left.Keys[keyIndex] != right.Keys[keyIndex] {
				return false
			}
		}
	}
	return true
}

func folderContainingKey(layout WorkbenchLayout, key string) (string, int) {
	for _, folder := range layout.Folders {
		for index, member := range folder.Keys {
			if member == key {
				return folder.ID, index
			}
		}
	}
	return "", -1
}

func removeKeyFromLayout(layout *WorkbenchLayout, key string) {
	for folderIndex := range layout.Folders {
		folder := &layout.Folders[folderIndex]
		filtered := folder.Keys[:0]
		for _, member := range folder.Keys {
			if member != key {
				filtered = append(filtered, member)
			}
		}
		folder.Keys = filtered
		if folder.Keys == nil {
			folder.Keys = []string{}
		}
	}
	root := layout.Root[:0]
	for _, entry := range layout.Root {
		if entry != key {
			root = append(root, entry)
		}
	}
	layout.Root = root
	if layout.Root == nil {
		layout.Root = []string{}
	}
}

func normalizeLayoutPlacement(placement *workbenchLayoutPlacement) (string, string, error) {
	if placement == nil || strings.TrimSpace(placement.Kind) == "" {
		return "last", "", nil
	}
	kind := strings.TrimSpace(placement.Kind)
	switch kind {
	case "first", "last":
		return kind, "", nil
	case "before", "after":
		if placement.Ref == "" {
			return "", "", fmt.Errorf("placement.ref is required for %s", kind)
		}
		return kind, placement.Ref, nil
	default:
		return "", "", fmt.Errorf("unknown placement kind %q", placement.Kind)
	}
}

func insertAt(entries []string, index int, value string) []string {
	if index < 0 {
		index = 0
	}
	if index > len(entries) {
		index = len(entries)
	}
	out := make([]string, 0, len(entries)+1)
	out = append(out, entries[:index]...)
	out = append(out, value)
	out = append(out, entries[index:]...)
	return out
}

func workbenchFolderByName(layout WorkbenchLayout, name string, exceptID string) error {
	normalized := normalizeWorkbenchFolderName(name)
	for _, folder := range layout.Folders {
		if folder.ID == exceptID {
			continue
		}
		if normalizeWorkbenchFolderName(folder.Name) == normalized {
			return fmt.Errorf("a folder named %q already exists", strings.TrimSpace(name))
		}
	}
	return nil
}

func applyWorkbenchLayoutOp(layout WorkbenchLayout, op workbenchLayoutOp, newFolderID func() string) (workbenchLayoutOpOutcome, error) {
	if !workbenchLayoutOpTypes[op.Type] {
		return workbenchLayoutOpOutcome{}, fmt.Errorf("unknown layout op %q", op.Type)
	}
	next := cloneWorkbenchLayout(layout)
	outcome := workbenchLayoutOpOutcome{Action: workbenchLayoutOpAction(op.Type), Detail: map[string]any{}}
	switch op.Type {
	case "move_key":
		if err := applyMoveKey(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.TargetKey = op.Key
		outcome.Detail["key"] = op.Key
		if op.Target != nil {
			outcome.Detail["target"] = op.Target
		}
		if op.Placement != nil {
			outcome.Detail["placement"] = op.Placement
		}
	case "move_folder":
		if err := applyMoveFolder(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.Detail["folderId"] = op.FolderID
		if op.Placement != nil {
			outcome.Detail["placement"] = op.Placement
		}
	case "create_folder":
		createdID, folder, err := applyCreateFolder(&next, op, newFolderID)
		if err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.CreatedFolderID = createdID
		outcome.Detail["folderId"] = createdID
		outcome.Detail["name"] = folder.Name
		if folder.Icon != "" {
			outcome.Detail["icon"] = folder.Icon
		}
		outcome.Detail["keys"] = append([]string{}, folder.Keys...)
	case "rename_folder":
		if err := applyRenameFolder(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.Detail["folderId"] = op.FolderID
		outcome.Detail["name"] = strings.TrimSpace(op.Name)
	case "set_folder_icon":
		if err := applySetFolderIcon(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.Detail["folderId"] = op.FolderID
		if op.Icon != nil && *op.Icon != "" {
			outcome.Detail["icon"] = *op.Icon
		} else {
			outcome.Detail["icon"] = ""
		}
	case "delete_folder":
		if err := applyDeleteFolder(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.Detail["folderId"] = op.FolderID
	case "set_folder_members":
		if err := applySetFolderMembers(&next, op); err != nil {
			return workbenchLayoutOpOutcome{}, err
		}
		outcome.Detail["folderId"] = op.FolderID
		if op.Keys != nil {
			outcome.Detail["keys"] = append([]string{}, (*op.Keys)...)
		}
	}
	outcome.Layout = next
	outcome.Changed = !workbenchLayoutEqual(layout, next)
	return outcome, nil
}

func applyMoveKey(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	if op.Key == "" || isFolderSlot(op.Key) {
		return errors.New("key must be a non-empty bot or group key")
	}
	if op.Target == nil || strings.TrimSpace(op.Target.Kind) == "" {
		return errors.New("target is required")
	}
	kind, ref, err := normalizeLayoutPlacement(op.Placement)
	if err != nil {
		return err
	}
	switch strings.TrimSpace(op.Target.Kind) {
	case "folder":
		folderID := op.Target.FolderID
		if folderID == "" {
			return errors.New("target.folderId is required")
		}
		folderIndex := -1
		for index, folder := range layout.Folders {
			if folder.ID == folderID {
				folderIndex = index
				break
			}
		}
		if folderIndex == -1 {
			return fmt.Errorf("folder %q not found", folderID)
		}
		removeKeyFromLayout(layout, op.Key)
		folder := &layout.Folders[folderIndex]
		switch kind {
		case "first":
			folder.Keys = insertAt(folder.Keys, 0, op.Key)
		case "last":
			folder.Keys = append(folder.Keys, op.Key)
		case "before", "after":
			refIndex := -1
			for index, member := range folder.Keys {
				if member == ref {
					refIndex = index
					break
				}
			}
			if refIndex == -1 {
				return fmt.Errorf("placement reference %q is not in folder %q", ref, folderID)
			}
			if kind == "after" {
				refIndex++
			}
			folder.Keys = insertAt(folder.Keys, refIndex, op.Key)
		}
		return nil
	case "root":
		removeKeyFromLayout(layout, op.Key)
		switch kind {
		case "first":
			layout.Root = insertAt(layout.Root, 0, op.Key)
		case "last":
			layout.Root = append(layout.Root, op.Key)
		case "before", "after":
			refIndex := -1
			for index, entry := range layout.Root {
				if entry == ref {
					refIndex = index
					break
				}
			}
			if refIndex == -1 {
				return fmt.Errorf("placement reference %q is not in root", ref)
			}
			if kind == "after" {
				refIndex++
			}
			layout.Root = insertAt(layout.Root, refIndex, op.Key)
		}
		return nil
	default:
		return fmt.Errorf("unknown move target %q", op.Target.Kind)
	}
}

func applyMoveFolder(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	folderID := op.FolderID
	if folderID == "" {
		return errors.New("folderId is required")
	}
	exists := false
	for _, folder := range layout.Folders {
		if folder.ID == folderID {
			exists = true
			break
		}
	}
	if !exists {
		return fmt.Errorf("folder %q not found", folderID)
	}
	kind, ref, err := normalizeLayoutPlacement(op.Placement)
	if err != nil {
		return err
	}
	slot := folderSlot(folderID)
	root := make([]string, 0, len(layout.Root))
	slotIndex := -1
	for index, entry := range layout.Root {
		if entry == slot {
			slotIndex = index
			continue
		}
		root = append(root, entry)
	}
	if slotIndex == -1 {
		return fmt.Errorf("folder %q has no root slot", folderID)
	}
	switch kind {
	case "first":
		root = insertAt(root, 0, slot)
	case "last":
		root = append(root, slot)
	case "before", "after":
		refIndex := -1
		for index, entry := range root {
			if entry == ref {
				refIndex = index
				break
			}
		}
		if refIndex == -1 {
			return fmt.Errorf("placement reference %q is not in root", ref)
		}
		if kind == "after" {
			refIndex++
		}
		root = insertAt(root, refIndex, slot)
	}
	layout.Root = root
	return nil
}

func applyCreateFolder(layout *WorkbenchLayout, op workbenchLayoutOp, newFolderID func() string) (string, WorkbenchFolder, error) {
	name := strings.TrimSpace(op.Name)
	if name == "" {
		return "", WorkbenchFolder{}, errors.New("folder name is required")
	}
	if err := workbenchFolderByName(*layout, name, ""); err != nil {
		return "", WorkbenchFolder{}, err
	}
	icon := ""
	if op.Icon != nil && *op.Icon != "" {
		icon = *op.Icon
	}
	keys := make([]string, 0)
	if op.Keys != nil {
		seen := make(map[string]bool)
		for _, key := range *op.Keys {
			if key == "" || isFolderSlot(key) {
				return "", WorkbenchFolder{}, fmt.Errorf("key %q must be a non-empty bot or group key", key)
			}
			if seen[key] {
				return "", WorkbenchFolder{}, fmt.Errorf("duplicate key %q", key)
			}
			if existingFolder, _ := folderContainingKey(*layout, key); existingFolder != "" {
				return "", WorkbenchFolder{}, fmt.Errorf("key %q already belongs to folder %q", key, existingFolder)
			}
			seen[key] = true
			keys = append(keys, key)
		}
	}
	id := ""
	for attempt := 0; attempt < 4; attempt++ {
		candidate := newFolderID()
		if candidate == "" || isFolderSlot(candidate) {
			continue
		}
		found := false
		for _, folder := range layout.Folders {
			if folder.ID == candidate {
				found = true
				break
			}
		}
		if !found {
			id = candidate
			break
		}
	}
	if id == "" {
		return "", WorkbenchFolder{}, errors.New("could not allocate a folder id")
	}
	folder := WorkbenchFolder{ID: id, Name: name, Icon: icon, Keys: keys}
	taken := make(map[string]bool, len(keys))
	for _, key := range keys {
		taken[key] = true
	}
	root := make([]string, 0, len(layout.Root)+1)
	for _, entry := range layout.Root {
		if !taken[entry] {
			root = append(root, entry)
		}
	}
	root = append(root, folderSlot(id))
	layout.Root = root
	layout.Folders = append(layout.Folders, folder)
	return id, folder, nil
}

func applyRenameFolder(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	index := -1
	for candidate, folder := range layout.Folders {
		if folder.ID == op.FolderID {
			index = candidate
			break
		}
	}
	if index == -1 {
		return fmt.Errorf("folder %q not found", op.FolderID)
	}
	name := strings.TrimSpace(op.Name)
	if name == "" {
		return errors.New("folder name is required")
	}
	if err := workbenchFolderByName(*layout, name, op.FolderID); err != nil {
		return err
	}
	layout.Folders[index].Name = name
	return nil
}

func applySetFolderIcon(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	index := -1
	for candidate, folder := range layout.Folders {
		if folder.ID == op.FolderID {
			index = candidate
			break
		}
	}
	if index == -1 {
		return fmt.Errorf("folder %q not found", op.FolderID)
	}
	icon := ""
	if op.Icon != nil && *op.Icon != "" {
		icon = *op.Icon
	}
	layout.Folders[index].Icon = icon
	return nil
}

func applyDeleteFolder(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	index := -1
	var folder WorkbenchFolder
	for candidate, entry := range layout.Folders {
		if entry.ID == op.FolderID {
			index = candidate
			folder = entry
			break
		}
	}
	if index == -1 {
		return fmt.Errorf("folder %q not found", op.FolderID)
	}
	slot := folderSlot(op.FolderID)
	slotIndex := -1
	for candidate, entry := range layout.Root {
		if entry == slot {
			slotIndex = candidate
			break
		}
	}
	root := make([]string, 0, len(layout.Root)+len(folder.Keys))
	if slotIndex == -1 {
		root = append(root, layout.Root...)
		root = append(root, folder.Keys...)
	} else {
		root = append(root, layout.Root[:slotIndex]...)
		root = append(root, folder.Keys...)
		root = append(root, layout.Root[slotIndex+1:]...)
	}
	folders := make([]WorkbenchFolder, 0, len(layout.Folders)-1)
	for candidate, entry := range layout.Folders {
		if candidate != index {
			folders = append(folders, entry)
		}
	}
	layout.Root = root
	layout.Folders = folders
	return nil
}

func applySetFolderMembers(layout *WorkbenchLayout, op workbenchLayoutOp) error {
	index := -1
	for candidate, folder := range layout.Folders {
		if folder.ID == op.FolderID {
			index = candidate
			break
		}
	}
	if index == -1 {
		return fmt.Errorf("folder %q not found", op.FolderID)
	}
	if op.Keys == nil {
		return errors.New("keys is required")
	}
	folder := &layout.Folders[index]
	// Matches desktop setFolderMembers/sanitizeMemberKeys: skip empty keys,
	// folder slots, duplicate keys, and keys owned by another folder.
	blocked := make(map[string]bool)
	for _, other := range layout.Folders {
		if other.ID == folder.ID {
			continue
		}
		for _, key := range other.Keys {
			blocked[key] = true
		}
	}
	keys := make([]string, 0, len(*op.Keys))
	seen := make(map[string]bool)
	for _, key := range *op.Keys {
		if key == "" || isFolderSlot(key) || blocked[key] || seen[key] {
			continue
		}
		seen[key] = true
		keys = append(keys, key)
	}
	current := folder.Keys
	currentSet := make(map[string]bool, len(current))
	for _, key := range current {
		currentSet[key] = true
	}
	nextSet := make(map[string]bool, len(keys))
	for _, key := range keys {
		nextSet[key] = true
	}
	removed := make([]string, 0)
	for _, key := range current {
		if !nextSet[key] {
			removed = append(removed, key)
		}
	}
	added := make(map[string]bool)
	for _, key := range keys {
		if !currentSet[key] {
			added[key] = true
		}
	}
	folder.Keys = keys
	root := make([]string, 0, len(layout.Root))
	for _, entry := range layout.Root {
		if !added[entry] {
			root = append(root, entry)
		}
	}
	root = append(root, removed...)
	layout.Root = root
	return nil
}
