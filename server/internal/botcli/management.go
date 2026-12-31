package botcli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type usageError struct {
	msg string
}

func (e *usageError) Error() string { return e.msg }

func isUsageError(err error) bool {
	var target *usageError
	return errors.As(err, &target)
}

// takeFlagValue parses "--flag value" or "--flag=value". matched reports
// whether arg belongs to flagName; ok is false when a separate value is
// missing. index advances past a consumed value.
func takeFlagValue(args []string, index *int, arg, flagName string) (value string, matched, ok bool) {
	if strings.HasPrefix(arg, flagName+"=") {
		return strings.TrimPrefix(arg, flagName+"="), true, true
	}
	if arg == flagName {
		if *index+1 >= len(args) {
			return "", true, false
		}
		*index++
		return args[*index], true, true
	}
	return "", false, true
}

func requireFlagValue(args []string, index *int, arg, flagName string, stderr io.Writer) (value string, matched, failed bool) {
	value, matched, ok := takeFlagValue(args, index, arg, flagName)
	if matched && !ok {
		fmt.Fprintf(stderr, "icodectl: %s requires a value\n", flagName)
		return "", true, true
	}
	return value, matched, false
}

func isFlag(arg, flagName string) bool {
	return arg == flagName || strings.HasPrefix(arg, flagName+"=")
}

var botUpdateOneWayDoorFlags = map[string]string{
	"--permission-mode":        "permissionMode",
	"--harness":                "harness",
	"--provider":               "providerId",
	"--provider-id":            "providerId",
	"--workspace":              "workspacePath",
	"--workspace-path":         "workspacePath",
	"--coordinator-approvals":  "coordinatorApprovals",
	"--confirm-harness-switch": "confirmHarnessSwitch",
}

// rejectBotUpdateForbiddenFlag rejects stage-2A one-way-door and capability
// flags before any API request is made.
func rejectBotUpdateForbiddenFlag(arg string, stderr io.Writer) bool {
	for flagName, field := range botUpdateOneWayDoorFlags {
		if isFlag(arg, flagName) {
			fmt.Fprintf(stderr,
				"icodectl: %s is not supported in stage 2A (one-way door, reserved for 2B; field %q)\n",
				flagName, field)
			return true
		}
	}
	if isFlag(arg, "--manage-bots") {
		fmt.Fprintln(stderr, "icodectl: --manage-bots is not allowed: only the owner can change bot capabilities")
		return true
	}
	return false
}

type cliManageBots struct {
	Enabled    bool `json:"enabled"`
	MaxSubBots int  `json:"maxSubBots"`
	MaxDepth   int  `json:"maxDepth"`
}

type cliBotLineage struct {
	HostID string `json:"hostId"`
	BotID  string `json:"botId"`
}

type cliBot struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Role           string          `json:"role"`
	Harness        string          `json:"harness"`
	ProviderID     string          `json:"providerId"`
	PermissionMode string          `json:"permissionMode"`
	Model          string          `json:"model"`
	ManageBots     *cliManageBots  `json:"manageBots,omitempty"`
	CreatedBy      *cliBotLineage  `json:"createdBy,omitempty"`
	CreatedAt      time.Time       `json:"createdAt"`
	UpdatedAt      time.Time       `json:"updatedAt"`
	Raw            json.RawMessage `json:"-"`
}

type cliMe struct {
	HostID        string         `json:"hostId"`
	BotID         string         `json:"botId"`
	CanManageBots bool           `json:"canManageBots"`
	Quotas        cliMeQuotas    `json:"quotas"`
	CreatedBy     *cliBotLineage `json:"createdBy,omitempty"`
}

type cliMeQuotas struct {
	MaxSubBots   int `json:"maxSubBots"`
	MaxDepth     int `json:"maxDepth"`
	SubBotCount  int `json:"subBotCount"`
	HostMaxBots  int `json:"hostMaxBots"`
	HostBotCount int `json:"hostBotCount"`
}

type cliGroupMember struct {
	ID         string `json:"id"`
	BotHostID  string `json:"botHostId"`
	BotID      string `json:"botId"`
	Name       string `json:"name"`
	Role       string `json:"role"`
	HostName   string `json:"hostName"`
	SessionID  string `json:"sessionId,omitempty"`
	Presence   string `json:"presence"`
	ActiveTurn string `json:"activeTurnId,omitempty"`
}

type cliGroupPostAuthor struct {
	Kind   string `json:"kind"`
	HostID string `json:"hostId"`
	BotID  string `json:"botId"`
	Name   string `json:"name"`
}

type cliGroupPendingRequest struct {
	RequestID string `json:"requestId"`
	Kind      string `json:"kind"`
}

type cliGroupTurn struct {
	ID             string                  `json:"id"`
	MemberName     string                  `json:"memberName"`
	Status         string                  `json:"status"`
	ReplyText      string                  `json:"replyText,omitempty"`
	Error          string                  `json:"error,omitempty"`
	PendingRequest *cliGroupPendingRequest `json:"pendingRequest,omitempty"`
}

type cliGroupPost struct {
	ID        string              `json:"id"`
	Seq       int64               `json:"seq"`
	Text      string              `json:"text"`
	Author    *cliGroupPostAuthor `json:"author,omitempty"`
	Turns     []cliGroupTurn      `json:"turns"`
	CreatedAt time.Time           `json:"createdAt"`
}

type cliGroupReplyMode struct {
	Kind  string `json:"kind"`
	BotID string `json:"botId,omitempty"`
}

type cliGroup struct {
	ID               string             `json:"id"`
	Name             string             `json:"name"`
	HostID           string             `json:"hostId"`
	HostName         string             `json:"hostName"`
	HostOnline       bool               `json:"hostOnline"`
	Folder           string             `json:"folder"`
	WorkspacePath    string             `json:"workspacePath"`
	Stopped          bool               `json:"stopped"`
	ReplyMode        *cliGroupReplyMode `json:"replyMode,omitempty"`
	LocalMemberCount int                `json:"localMemberCount"`
	Members          []cliGroupMember   `json:"members"`
	Posts            []cliGroupPost     `json:"posts,omitempty"`
	CreatedAt        time.Time          `json:"createdAt"`
	UpdatedAt        time.Time          `json:"updatedAt"`
}

type cliBotChat struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Kind      string    `json:"kind"`
	State     string    `json:"state"`
	Harness   string    `json:"harness"`
	BotHome   bool      `json:"botHome,omitempty"`
	Archived  bool      `json:"archived,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type cliBotChatMessage struct {
	Ordinal   int64     `json:"ordinal"`
	TurnID    string    `json:"turnId,omitempty"`
	Role      string    `json:"role"`
	Kind      string    `json:"kind"`
	Text      string    `json:"text,omitempty"`
	Tool      string    `json:"tool,omitempty"`
	Status    string    `json:"status,omitempty"`
	CreatedAt time.Time `json:"createdAt,omitempty"`
}

type cliBotChatStreaming struct {
	TurnID string `json:"turnId,omitempty"`
	Text   string `json:"text"`
}

type cliBotChatRead struct {
	ChatID    string               `json:"chatId"`
	BotID     string               `json:"botId"`
	Title     string               `json:"title,omitempty"`
	Limit     int                  `json:"limit"`
	Messages  []cliBotChatMessage  `json:"messages"`
	Streaming *cliBotChatStreaming `json:"streaming,omitempty"`
	HasMore   bool                 `json:"hasMore"`
}

type cliBotAttachmentUpload struct {
	AttachmentID string `json:"attachmentId"`
}

// resolveBotRefForCLI resolves a bot positional argument the stage-1 way:
// <hostId>/<botId> is literal, bare bot_ ids are literal, and other bare refs
// match a bot name on the actor's host.
func resolveBotRefForCLI(c *client, host, ref string) (string, string, error) {
	hostID, botID, err := splitBotRef(host, ref)
	if err != nil {
		return "", "", &usageError{msg: err.Error()}
	}
	if !strings.Contains(ref, "/") && !strings.HasPrefix(botID, "bot_") {
		records, fetchErr := fetchBotRecords(c, hostID)
		if fetchErr != nil {
			return "", "", fetchErr
		}
		record, resolveErr := resolveBotName(records, botID)
		if resolveErr != nil {
			return "", "", resolveErr
		}
		botID = record.ID
	}
	return hostID, botID, nil
}

func addHostQuery(path, host string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return path
	}
	return path + "?host=" + url.QueryEscape(host)
}

func splitBotRef(host, ref string) (string, string, error) {
	ref = strings.TrimSpace(ref)
	host = strings.TrimSpace(host)
	if ref == "" {
		return "", "", errors.New("a bot reference is required (<hostId>/<botId>)")
	}
	if parsedHost, botID, ok := strings.Cut(ref, "/"); ok {
		if parsedHost == "" || botID == "" || strings.Contains(botID, "/") {
			return "", "", errors.New("bot reference must be <hostId>/<botId>")
		}
		if host != "" && host != parsedHost {
			return "", "", fmt.Errorf("bot reference %q is not on host %q", ref, host)
		}
		return parsedHost, botID, nil
	}
	if host != "" {
		return host, ref, nil
	}
	return "", ref, nil
}

func fetchBotRecords(c *client, host string) ([]cliBot, error) {
	var response struct {
		Bots []cliBot `json:"bots"`
	}
	if err := c.call(context.Background(), http.MethodGet, addHostQuery("/v1/bot/bots", host), nil, &response, defaultTimeout); err != nil {
		return nil, err
	}
	return response.Bots, nil
}

func resolveBotName(records []cliBot, token string) (cliBot, error) {
	token = strings.TrimPrefix(strings.TrimSpace(token), "@")
	if token == "" {
		return cliBot{}, errors.New("a bot reference is required")
	}
	id := token
	if _, botID, ok := strings.Cut(token, "/"); ok {
		id = botID
	}
	for _, record := range records {
		if record.ID == id || record.ID == token {
			return record, nil
		}
	}
	if !strings.Contains(token, "/") && !strings.HasPrefix(token, "bot_") {
		var matches []cliBot
		for _, record := range records {
			if strings.EqualFold(strings.TrimSpace(record.Name), token) {
				matches = append(matches, record)
			}
		}
		if len(matches) == 1 {
			return matches[0], nil
		}
		if len(matches) > 1 {
			return cliBot{}, fmt.Errorf("multiple bots are named %q; use <hostId>/<botId>", token)
		}
	}
	return cliBot{}, fmt.Errorf("bot not found: %s", token)
}

func splitCommaList(value string) []string {
	var out []string
	for _, part := range strings.Split(value, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func readInstructionsFile(text, file string, stdin io.Reader) (string, error) {
	text = strings.TrimSpace(text)
	file = strings.TrimSpace(file)
	if text != "" && file != "" {
		return "", errors.New("use either --instructions or --instructions-file, not both")
	}
	if file == "" {
		return text, nil
	}
	if file == "-" {
		data, err := io.ReadAll(io.LimitReader(stdin, maxPromptBytes+1))
		if err != nil {
			return "", err
		}
		if len(data) > maxPromptBytes {
			return "", errors.New("instructions are too large")
		}
		return strings.TrimSpace(string(data)), nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return "", fmt.Errorf("read instructions file: %w", err)
	}
	if len(data) > maxPromptBytes {
		return "", errors.New("instructions are too large")
	}
	return strings.TrimSpace(string(data)), nil
}

func runMe(cfg config, args []string, stdout, stderr io.Writer) int {
	asJSON := false
	for _, arg := range args {
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			fmt.Fprintln(stdout, "usage: icodectl me [--json]")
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
	var response cliMe
	if err := c.call(context.Background(), http.MethodGet, "/v1/bot/me", nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	fmt.Fprintf(stdout, "Host: %s\nBot: %s\nCan manage bots: %s\n",
		response.HostID, response.BotID, yesNo(response.CanManageBots))
	fmt.Fprintf(stdout, "Quotas: sub-bots %d/%d · maxDepth %d · host bots %d/%d\n",
		response.Quotas.SubBotCount, response.Quotas.MaxSubBots, response.Quotas.MaxDepth,
		response.Quotas.HostBotCount, response.Quotas.HostMaxBots)
	if response.CreatedBy != nil {
		fmt.Fprintf(stdout, "Created by: %s/%s\n", response.CreatedBy.HostID, response.CreatedBy.BotID)
	}
	return 0
}

func yesNo(value bool) string {
	if value {
		return "yes"
	}
	return "no"
}

func runBot(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing bot command (try `icodectl bot list`)")
		return 2
	}
	switch args[0] {
	case "list":
		return runBotList(cfg, args[1:], stdout, stderr)
	case "show":
		return runBotShow(cfg, args[1:], stdout, stderr)
	case "create":
		return runBotCreate(cfg, args[1:], stdin, stdout, stderr)
	case "update":
		return runBotUpdate(cfg, args[1:], stdin, stdout, stderr)
	case "chats":
		return runBotChats(cfg, args[1:], stdout, stderr)
	case "read":
		return runBotRead(cfg, args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl bot <list|show|create|update|chats|read> ...")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown bot command %q\n", args[0])
		return 2
	}
}

func runBotList(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host   string
		asJSON bool
	)
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--host="):
			host = strings.TrimPrefix(arg, "--host=")
		case arg == "--host":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --host requires a value")
				return 2
			}
			index++
			host = args[index]
		case arg == "-h" || arg == "--help":
			fmt.Fprintln(stdout, "usage: icodectl bot list [--host <hostId>] [--json]")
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
	var response struct {
		Bots []cliBot `json:"bots"`
	}
	if err := c.call(context.Background(), http.MethodGet, addHostQuery("/v1/bot/bots", host), nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if len(response.Bots) == 0 {
		fmt.Fprintln(stdout, "No bots found.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tROLE\tHARNESS\tPERMISSION\tMANAGE BOTS\tCREATED BY")
	for _, bot := range response.Bots {
		manage := "off"
		if bot.ManageBots != nil && bot.ManageBots.Enabled {
			manage = fmt.Sprintf("on (%d sub-bots, depth %d)", bot.ManageBots.MaxSubBots, bot.ManageBots.MaxDepth)
		}
		createdBy := "—"
		if bot.CreatedBy != nil && bot.CreatedBy.BotID != "" {
			createdBy = bot.CreatedBy.BotID
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
			bot.ID, bot.Name, nonEmpty(bot.Role, "—"), bot.Harness, bot.PermissionMode, manage, createdBy)
	}
	_ = tw.Flush()
	return 0
}

func runBotShow(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host   string
		ref    string
		asJSON bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl bot show <hostId>/<botId> [--host <hostId>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--host="):
			host = strings.TrimPrefix(arg, "--host=")
		case arg == "--host":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --host requires a value")
				return 2
			}
			index++
			host = args[index]
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if ref != "" {
				usage(stderr)
				return 2
			}
			ref = strings.TrimSpace(arg)
		}
	}
	if ref == "" {
		usage(stderr)
		return 2
	}
	hostID, botID, err := splitBotRef(host, ref)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Bot cliBot `json:"bot"`
	}
	path := addHostQuery("/v1/bot/bots/"+url.PathEscape(botID), hostID)
	if err := c.call(context.Background(), http.MethodGet, path, nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printBotDetails(stdout, response.Bot)
	return 0
}

func printBotDetails(out io.Writer, bot cliBot) {
	fmt.Fprintf(out, "Bot %s — %s\n", bot.ID, bot.Name)
	if bot.Role != "" {
		fmt.Fprintf(out, "Role: %s\n", bot.Role)
	}
	fmt.Fprintf(out, "Harness: %s\n", bot.Harness)
	fmt.Fprintf(out, "Permission mode: %s\n", bot.PermissionMode)
	if bot.Model != "" {
		fmt.Fprintf(out, "Model: %s\n", bot.Model)
	}
	if bot.ProviderID != "" {
		fmt.Fprintf(out, "Provider: %s\n", bot.ProviderID)
	}
	if bot.ManageBots != nil && bot.ManageBots.Enabled {
		fmt.Fprintf(out, "Manage bots: on (max sub-bots %d, max depth %d)\n",
			bot.ManageBots.MaxSubBots, bot.ManageBots.MaxDepth)
	} else {
		fmt.Fprintln(out, "Manage bots: off")
	}
	if bot.CreatedBy != nil && bot.CreatedBy.BotID != "" {
		fmt.Fprintf(out, "Created by: %s/%s\n", bot.CreatedBy.HostID, bot.CreatedBy.BotID)
	}
	if !bot.CreatedAt.IsZero() {
		fmt.Fprintf(out, "Created: %s\n", bot.CreatedAt.Local().Format(time.RFC3339))
	}
	if !bot.UpdatedAt.IsZero() {
		fmt.Fprintf(out, "Updated: %s\n", bot.UpdatedAt.Local().Format(time.RFC3339))
	}
}

func runBotCreate(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	var (
		host, name, role, instructions, instructionsFile string
		harness, model, provider, permissionMode         string
		asJSON                                           bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl bot create --host <hostId> --name <name> [--role <role>] [--instructions <text> | --instructions-file <path>] [--harness <h>] [--model <m>] [--provider <p>] [--permission-mode <m>] [--json]")
	}
	valueFlag := func(index *int, arg, flagName string) (string, bool) {
		if strings.HasPrefix(arg, flagName+"=") {
			return strings.TrimPrefix(arg, flagName+"="), true
		}
		if arg == flagName {
			if *index+1 >= len(args) {
				fmt.Fprintf(stderr, "icodectl: %s requires a value\n", flagName)
				return "", false
			}
			*index++
			return args[*index], true
		}
		return "", false
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		default:
			if value, ok := valueFlag(&index, arg, "--host"); ok {
				host = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--name"); ok {
				name = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--role"); ok {
				role = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--instructions"); ok {
				instructions = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--instructions-file"); ok {
				instructionsFile = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--harness"); ok {
				harness = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--model"); ok {
				model = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--provider"); ok {
				provider = value
				continue
			}
			if value, ok := valueFlag(&index, arg, "--permission-mode"); ok {
				permissionMode = value
				continue
			}
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		}
	}
	name = strings.TrimSpace(name)
	if name == "" {
		fmt.Fprintln(stderr, "icodectl: --name is required")
		return 2
	}
	instructionText, err := readInstructionsFile(instructions, instructionsFile, stdin)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	body := map[string]any{"name": name}
	if strings.TrimSpace(role) != "" {
		body["role"] = strings.TrimSpace(role)
	}
	if instructionText != "" {
		body["instructions"] = instructionText
	}
	if strings.TrimSpace(harness) != "" {
		body["harness"] = strings.TrimSpace(harness)
	}
	if strings.TrimSpace(model) != "" {
		body["model"] = strings.TrimSpace(model)
	}
	if strings.TrimSpace(provider) != "" {
		body["providerId"] = strings.TrimSpace(provider)
	}
	if strings.TrimSpace(permissionMode) != "" {
		body["permissionMode"] = strings.TrimSpace(permissionMode)
	}
	var response struct {
		Bot cliBot `json:"bot"`
	}
	if err := c.call(context.Background(), http.MethodPost, addHostQuery("/v1/bot/bots", host), body, &response, startTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	bot := response.Bot
	fmt.Fprintf(stdout, "Created bot %s (%s).\n", bot.ID, bot.Name)
	if bot.Role != "" {
		fmt.Fprintf(stdout, "  role: %s\n", bot.Role)
	}
	if bot.Harness != "" {
		fmt.Fprintf(stdout, "  harness: %s\n", bot.Harness)
	}
	if bot.PermissionMode != "" {
		fmt.Fprintf(stdout, "  permission: %s\n", bot.PermissionMode)
	}
	if bot.CreatedBy != nil && bot.CreatedBy.BotID != "" {
		fmt.Fprintf(stdout, "  created by: %s/%s\n", bot.CreatedBy.HostID, bot.CreatedBy.BotID)
	}
	return 0
}

func runBotUpdate(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	var (
		host, ref, name, role, instructions, instructionsFile, model string
		haveName, haveRole, haveInstructions, haveModel              bool
		haveInstructionsFile                                         bool
		asJSON                                                       bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl bot update <hostId>/<botId> [--name <name>] [--role <role>] [--instructions <text> | --instructions-file <path>] [--model <model>] [--host <hostId>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case isFlag(arg, "--host"):
			value, _, failed := requireFlagValue(args, &index, arg, "--host", stderr)
			if failed {
				return 2
			}
			host = value
		case isFlag(arg, "--name"):
			value, _, failed := requireFlagValue(args, &index, arg, "--name", stderr)
			if failed {
				return 2
			}
			name, haveName = value, true
		case isFlag(arg, "--role"):
			value, _, failed := requireFlagValue(args, &index, arg, "--role", stderr)
			if failed {
				return 2
			}
			role, haveRole = value, true
		case isFlag(arg, "--instructions"):
			value, _, failed := requireFlagValue(args, &index, arg, "--instructions", stderr)
			if failed {
				return 2
			}
			instructions, haveInstructions = value, true
		case isFlag(arg, "--instructions-file"):
			value, _, failed := requireFlagValue(args, &index, arg, "--instructions-file", stderr)
			if failed {
				return 2
			}
			instructionsFile, haveInstructionsFile = value, true
		case isFlag(arg, "--model"):
			value, _, failed := requireFlagValue(args, &index, arg, "--model", stderr)
			if failed {
				return 2
			}
			model, haveModel = value, true
		case strings.HasPrefix(arg, "-"):
			if rejectBotUpdateForbiddenFlag(arg, stderr) {
				return 2
			}
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if ref != "" {
				usage(stderr)
				return 2
			}
			ref = strings.TrimSpace(arg)
		}
	}
	if ref == "" {
		usage(stderr)
		return 2
	}
	if haveInstructions && haveInstructionsFile {
		fmt.Fprintln(stderr, "icodectl: use either --instructions or --instructions-file, not both")
		return 2
	}
	if !haveName && !haveRole && !haveInstructions && !haveInstructionsFile && !haveModel {
		fmt.Fprintln(stderr, "icodectl: at least one of --name, --role, --instructions, --instructions-file, or --model is required")
		return 2
	}
	if haveName && strings.TrimSpace(name) == "" {
		fmt.Fprintln(stderr, "icodectl: --name cannot be empty")
		return 2
	}
	instructionText, err := readInstructionsFile(instructions, instructionsFile, stdin)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	hostID, botID, err := resolveBotRefForCLI(c, host, ref)
	if err != nil {
		if isUsageError(err) {
			fmt.Fprintln(stderr, "icodectl:", err)
			return 2
		}
		return fail(stderr, err)
	}
	body := map[string]any{}
	if haveName {
		body["name"] = strings.TrimSpace(name)
	}
	if haveRole {
		body["role"] = strings.TrimSpace(role)
	}
	if haveInstructions || haveInstructionsFile {
		body["instructions"] = instructionText
	}
	if haveModel {
		body["model"] = strings.TrimSpace(model)
	}
	var response struct {
		Bot cliBot `json:"bot"`
	}
	path := addHostQuery("/v1/bot/bots/"+url.PathEscape(botID), hostID)
	if err := c.call(context.Background(), http.MethodPatch, path, body, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printBotDetails(stdout, response.Bot)
	return 0
}

func runBotChats(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host, ref string
		asJSON    bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl bot chats <hostId>/<botId> [--host <hostId>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case isFlag(arg, "--host"):
			value, _, failed := requireFlagValue(args, &index, arg, "--host", stderr)
			if failed {
				return 2
			}
			host = value
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if ref != "" {
				usage(stderr)
				return 2
			}
			ref = strings.TrimSpace(arg)
		}
	}
	if ref == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	hostID, botID, err := resolveBotRefForCLI(c, host, ref)
	if err != nil {
		if isUsageError(err) {
			fmt.Fprintln(stderr, "icodectl:", err)
			return 2
		}
		return fail(stderr, err)
	}
	var response struct {
		Sessions  []cliBotChat `json:"sessions"`
		Truncated bool         `json:"truncated,omitempty"`
	}
	path := addHostQuery("/v1/bot/bots/"+url.PathEscape(botID)+"/chats", hostID)
	if err := c.call(context.Background(), http.MethodGet, path, nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if len(response.Sessions) == 0 {
		fmt.Fprintln(stdout, "No chats found.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tTITLE\tKIND\tSTATE\tUPDATED")
	for _, chat := range response.Sessions {
		updated := "—"
		if !chat.UpdatedAt.IsZero() {
			updated = chat.UpdatedAt.Local().Format(time.RFC3339)
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n",
			chat.ID, nonEmpty(chat.Title, "—"), nonEmpty(chat.Kind, "—"), nonEmpty(chat.State, "—"), updated)
	}
	_ = tw.Flush()
	return 0
}

func runBotRead(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host, ref, chatID, rawLimit string
		haveLimit                   bool
		asJSON                      bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl bot read <hostId>/<botId> --chat <chatId> [--limit <n>] [--host <hostId>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case isFlag(arg, "--host"):
			value, _, failed := requireFlagValue(args, &index, arg, "--host", stderr)
			if failed {
				return 2
			}
			host = value
		case isFlag(arg, "--chat"):
			value, _, failed := requireFlagValue(args, &index, arg, "--chat", stderr)
			if failed {
				return 2
			}
			chatID = strings.TrimSpace(value)
		case isFlag(arg, "--limit"):
			value, _, failed := requireFlagValue(args, &index, arg, "--limit", stderr)
			if failed {
				return 2
			}
			rawLimit, haveLimit = value, true
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if ref != "" {
				usage(stderr)
				return 2
			}
			ref = strings.TrimSpace(arg)
		}
	}
	if ref == "" || chatID == "" {
		if ref != "" && chatID == "" {
			fmt.Fprintln(stderr, "icodectl: --chat is required")
		}
		usage(stderr)
		return 2
	}
	limit := 0
	if haveLimit {
		parsed, err := strconv.Atoi(strings.TrimSpace(rawLimit))
		if err != nil || parsed <= 0 {
			fmt.Fprintln(stderr, "icodectl: --limit must be a positive integer")
			return 2
		}
		if parsed > 200 {
			fmt.Fprintln(stderr, "icodectl: --limit must be between 1 and 200")
			return 2
		}
		limit = parsed
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	hostID, botID, err := resolveBotRefForCLI(c, host, ref)
	if err != nil {
		if isUsageError(err) {
			fmt.Fprintln(stderr, "icodectl:", err)
			return 2
		}
		return fail(stderr, err)
	}
	query := url.Values{}
	if hostID != "" {
		query.Set("host", hostID)
	}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	path := "/v1/bot/bots/" + url.PathEscape(botID) + "/chats/" + url.PathEscape(chatID)
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var response cliBotChatRead
	if err := c.call(context.Background(), http.MethodGet, path, nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	title := strings.TrimSpace(response.Title)
	if title == "" {
		title = response.ChatID
	}
	fmt.Fprintf(stdout, "Chat %s — %s (%d message(s))\n", response.ChatID, title, len(response.Messages))
	if len(response.Messages) == 0 {
		fmt.Fprintln(stdout, "No messages.")
	}
	for _, message := range response.Messages {
		label := fmt.Sprintf("[%d] %s", message.Ordinal, message.Role)
		switch message.Kind {
		case "tool":
			line := fmt.Sprintf("%s tool: %s", label, message.Tool)
			if message.Status != "" {
				line += " (" + message.Status + ")"
			}
			fmt.Fprintln(stdout, line)
		case "reasoning":
			fmt.Fprintf(stdout, "%s (reasoning): %s\n", label, message.Text)
		default:
			fmt.Fprintf(stdout, "%s: %s\n", label, message.Text)
		}
	}
	if response.Streaming != nil && strings.TrimSpace(response.Streaming.Text) != "" {
		fmt.Fprintf(stdout, "[streaming] %s\n", response.Streaming.Text)
	}
	if response.HasMore {
		fmt.Fprintln(stdout, "(older messages omitted; raise --limit to read more)")
	}
	return 0
}

func runGroup(cfg config, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing group command (try `icodectl group list`)")
		return 2
	}
	switch args[0] {
	case "list":
		return runGroupList(cfg, args[1:], stdout, stderr)
	case "show":
		return runGroupShow(cfg, args[1:], stdout, stderr)
	case "create":
		return runGroupCreate(cfg, args[1:], stdout, stderr)
	case "update":
		return runGroupUpdate(cfg, args[1:], stdout, stderr)
	case "add-member":
		return runGroupAddMember(cfg, args[1:], stdout, stderr)
	case "remove-member":
		return runGroupRemoveMember(cfg, args[1:], stdout, stderr)
	case "post":
		return runGroupPost(cfg, args[1:], stdout, stderr)
	case "turn":
		return runGroupTurn(cfg, args[1:], stdout, stderr)
	case "respond":
		return runGroupRespond(cfg, args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl group <list|show|create|update|add-member|remove-member|post|turn|respond> ...")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown group command %q\n", args[0])
		return 2
	}
}

func runGroupList(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host   string
		asJSON bool
	)
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--host="):
			host = strings.TrimPrefix(arg, "--host=")
		case arg == "--host":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --host requires a value")
				return 2
			}
			index++
			host = args[index]
		case arg == "-h" || arg == "--help":
			fmt.Fprintln(stdout, "usage: icodectl group list [--host <hostId>] [--json]")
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
	var response struct {
		Groups []cliGroup `json:"groups"`
	}
	if err := c.call(context.Background(), http.MethodGet, addHostQuery("/v1/bot/groups", host), nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if len(response.Groups) == 0 {
		fmt.Fprintln(stdout, "No group rooms found.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tNAME\tHOST\tMEMBERS")
	for _, group := range response.Groups {
		names := make([]string, 0, len(group.Members))
		for _, member := range group.Members {
			names = append(names, member.Name)
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", group.ID, group.Name, nonEmpty(group.HostName, group.HostID),
			nonEmpty(strings.Join(names, ", "), "—"))
	}
	_ = tw.Flush()
	return 0
}

func runGroupShow(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID string
		asJSON  bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group show <groupId> [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID != "" {
				usage(stderr)
				return 2
			}
			groupID = strings.TrimSpace(arg)
		}
	}
	if groupID == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodGet,
		"/v1/bot/groups/"+url.PathEscape(groupID), nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printGroupDetails(stdout, response.Group)
	return 0
}

func printGroupDetails(out io.Writer, group cliGroup) {
	fmt.Fprintf(out, "Room %s — %s\n", group.ID, group.Name)
	fmt.Fprintf(out, "Host: %s (%s)\n", nonEmpty(group.HostName, group.HostID), group.HostID)
	if group.ReplyMode != nil {
		mode := group.ReplyMode.Kind
		if group.ReplyMode.Kind == "bot" && group.ReplyMode.BotID != "" {
			name := group.ReplyMode.BotID
			for _, member := range group.Members {
				if member.BotID == group.ReplyMode.BotID {
					name = member.Name
					break
				}
			}
			mode = "bot:" + name
		}
		fmt.Fprintf(out, "Replies: %s\n", mode)
	}
	if len(group.Members) == 0 {
		fmt.Fprintln(out, "Members: none")
	} else {
		names := make([]string, 0, len(group.Members))
		for _, member := range group.Members {
			names = append(names, fmt.Sprintf("%s [%s]", member.Name, member.BotID))
		}
		fmt.Fprintf(out, "Members (%d): %s\n", len(group.Members), strings.Join(names, ", "))
	}
	fmt.Fprintf(out, "Posts: %d\n", len(group.Posts))
	for _, post := range group.Posts {
		author := "owner"
		if post.Author != nil {
			author = post.Author.Name + " (bot)"
		}
		fmt.Fprintf(out, "  #%d %s — %s\n", post.Seq, author, post.Text)
		for _, turn := range post.Turns {
			line := fmt.Sprintf("    ↳ %s (%s) [turn %s]", turn.MemberName, turn.Status, turn.ID)
			if turn.PendingRequest != nil && turn.PendingRequest.RequestID != "" {
				line += fmt.Sprintf(" [request %s (%s)]", turn.PendingRequest.RequestID, turn.PendingRequest.Kind)
			}
			if strings.TrimSpace(turn.ReplyText) != "" {
				reply := strings.TrimSpace(turn.ReplyText)
				if len([]rune(reply)) > 200 {
					reply = string([]rune(reply)[:200]) + "…"
				}
				line += ": " + reply
			} else if strings.TrimSpace(turn.Error) != "" {
				line += ": " + turn.Error
			}
			fmt.Fprintln(out, line)
		}
	}
}

func runGroupCreate(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		host      string
		name      string
		members   string
		replyMode string
		asJSON    bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group create --host <hostId> --name <name> [--members <bot>[,<bot>…]] [--reply-mode <mode>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		next := func(flag string) (string, bool) {
			if strings.HasPrefix(arg, flag+"=") {
				return strings.TrimPrefix(arg, flag+"="), true
			}
			if arg == flag {
				if index+1 >= len(args) {
					fmt.Fprintf(stderr, "icodectl: %s requires a value\n", flag)
					return "", false
				}
				index++
				return args[index], true
			}
			return "", false
		}
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		default:
			if value, ok := next("--host"); ok {
				host = value
				continue
			}
			if value, ok := next("--name"); ok {
				name = value
				continue
			}
			if value, ok := next("--members"); ok {
				members = value
				continue
			}
			if value, ok := next("--reply-mode"); ok {
				replyMode = value
				continue
			}
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		}
	}
	name = strings.TrimSpace(name)
	if name == "" {
		fmt.Fprintln(stderr, "icodectl: --name is required")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var (
		records      []cliBot
		recordsReady bool
	)
	loadRecords := func() ([]cliBot, error) {
		if recordsReady {
			return records, nil
		}
		records, err = fetchBotRecords(c, host)
		if err != nil {
			return nil, err
		}
		recordsReady = true
		return records, nil
	}
	memberTokens := splitCommaList(members)
	type memberInput struct {
		hostID string
		botID  string
	}
	memberInputs := make([]memberInput, 0, len(memberTokens))
	usedExplicitHost := false
	for _, token := range memberTokens {
		if parsedHost, botID, ok := strings.Cut(token, "/"); ok && parsedHost != "" && botID != "" && !strings.Contains(botID, "/") {
			if host != "" && parsedHost != host {
				fmt.Fprintf(stderr, "icodectl: member %q is not on host %q\n", token, host)
				return 2
			}
			usedExplicitHost = true
			memberInputs = append(memberInputs, memberInput{hostID: parsedHost, botID: botID})
			continue
		}
		if strings.HasPrefix(token, "bot_") {
			memberInputs = append(memberInputs, memberInput{botID: token})
			continue
		}
		all, err := loadRecords()
		if err != nil {
			return fail(stderr, err)
		}
		record, err := resolveBotName(all, token)
		if err != nil {
			fmt.Fprintln(stderr, "icodectl:", err)
			return 1
		}
		memberInputs = append(memberInputs, memberInput{botID: record.ID})
	}
	var replyModeBody map[string]any
	if trimmed := strings.TrimSpace(replyMode); trimmed != "" {
		modeBody, err := resolveReplyModeBody(trimmed, host, loadRecords)
		if err != nil {
			if isUsageError(err) {
				fmt.Fprintln(stderr, "icodectl:", err)
				return 2
			}
			return fail(stderr, err)
		}
		replyModeBody = modeBody
	}
	body := map[string]any{"name": name}
	if len(memberInputs) > 0 {
		if usedExplicitHost && host == "" {
			membersBody := make([]map[string]any, 0, len(memberInputs))
			for _, input := range memberInputs {
				entry := map[string]any{"botId": input.botID}
				if input.hostID != "" {
					entry["hostId"] = input.hostID
				}
				membersBody = append(membersBody, entry)
			}
			body["members"] = membersBody
		} else {
			ids := make([]string, 0, len(memberInputs))
			for _, input := range memberInputs {
				ids = append(ids, input.botID)
			}
			body["memberBotIds"] = ids
		}
	}
	if replyModeBody != nil {
		body["replyMode"] = replyModeBody
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		addHostQuery("/v1/bot/groups", host), body, &response, startTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	group := response.Group
	fmt.Fprintf(stdout, "Created room %s (%s) with %d member(s).\n", group.ID, group.Name, len(group.Members))
	for _, member := range group.Members {
		fmt.Fprintf(stdout, "  member: %s (%s)\n", member.Name, member.BotID)
	}
	return 0
}

func runGroupAddMember(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID string
		ref     string
		asJSON  bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group add-member <groupId> <bot> [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID == "" {
				groupID = strings.TrimSpace(arg)
			} else if ref == "" {
				ref = strings.TrimSpace(arg)
			} else {
				usage(stderr)
				return 2
			}
		}
	}
	if groupID == "" || ref == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	body := map[string]any{}
	label := ref
	if parsedHost, botID, ok := strings.Cut(ref, "/"); ok && parsedHost != "" && botID != "" && !strings.Contains(botID, "/") {
		body["hostId"] = parsedHost
		body["botId"] = botID
	} else if strings.HasPrefix(ref, "bot_") {
		body["botId"] = ref
	} else {
		records, err := fetchBotRecords(c, "")
		if err != nil {
			return fail(stderr, err)
		}
		record, err := resolveBotName(records, ref)
		if err != nil {
			fmt.Fprintln(stderr, "icodectl:", err)
			return 1
		}
		body["botId"] = record.ID
		label = nonEmpty(record.Name, record.ID)
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/groups/"+url.PathEscape(groupID)+"/members", body, &response, startTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	fmt.Fprintf(stdout, "Added %s to room %s.\n", label, groupID)
	return 0
}

func runGroupRemoveMember(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID  string
		memberID string
		asJSON   bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group remove-member <groupId> <memberId> [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID == "" {
				groupID = strings.TrimSpace(arg)
			} else if memberID == "" {
				memberID = strings.TrimSpace(arg)
			} else {
				usage(stderr)
				return 2
			}
		}
	}
	if groupID == "" || memberID == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodDelete,
		"/v1/bot/groups/"+url.PathEscape(groupID)+"/members/"+url.PathEscape(memberID),
		nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	fmt.Fprintf(stdout, "Removed member %s from room %s.\n", memberID, groupID)
	return 0
}

func runGroupPost(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID     string
		text        string
		mentions    []string
		attachments []string
		asJSON      bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group post <groupId> --text <text> [--mention <bot>…] [--attach <path>…] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--text="):
			text = strings.TrimPrefix(arg, "--text=")
		case arg == "--text":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --text requires a value")
				return 2
			}
			index++
			text = args[index]
		case strings.HasPrefix(arg, "--mention="):
			mentions = append(mentions, splitCommaList(strings.TrimPrefix(arg, "--mention="))...)
		case arg == "--mention":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --mention requires a value")
				return 2
			}
			index++
			mentions = append(mentions, splitCommaList(args[index])...)
		case isFlag(arg, "--attach"):
			value, _, failed := requireFlagValue(args, &index, arg, "--attach", stderr)
			if failed {
				return 2
			}
			if trimmed := strings.TrimSpace(value); trimmed != "" {
				attachments = append(attachments, trimmed)
			}
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID != "" {
				usage(stderr)
				return 2
			}
			groupID = strings.TrimSpace(arg)
		}
	}
	if groupID == "" {
		usage(stderr)
		return 2
	}
	text = strings.TrimSpace(text)
	if text == "" && len(mentions) == 0 && len(attachments) == 0 {
		fmt.Fprintln(stderr, "icodectl: --text or --attach is required")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	if len(mentions) > 0 {
		records, err := fetchBotRecords(c, "")
		if err != nil {
			return fail(stderr, err)
		}
		prefixes := make([]string, 0, len(mentions))
		for _, token := range mentions {
			record, err := resolveBotName(records, token)
			if err != nil {
				fmt.Fprintln(stderr, "icodectl:", err)
				return 1
			}
			name := strings.TrimSpace(record.Name)
			if name == "" {
				name = record.ID
			}
			marker := "@" + name
			if strings.Contains(text, marker) {
				continue
			}
			already := false
			for _, entry := range prefixes {
				if entry == marker {
					already = true
					break
				}
			}
			if !already {
				prefixes = append(prefixes, marker)
			}
		}
		if len(prefixes) > 0 {
			prefix := strings.Join(prefixes, " ") + " "
			if text == "" {
				text = strings.TrimSpace(prefix)
			} else {
				text = prefix + text
			}
		}
	}
	if text == "" && len(attachments) == 0 {
		fmt.Fprintln(stderr, "icodectl: --text is required")
		return 2
	}
	attachmentIDs := make([]string, 0, len(attachments))
	for _, path := range attachments {
		attachmentID, err := uploadGroupAttachmentFile(c, groupID, path)
		if err != nil {
			return fail(stderr, err)
		}
		attachmentIDs = append(attachmentIDs, attachmentID)
	}
	body := map[string]any{"text": text}
	if len(attachmentIDs) > 0 {
		body["attachments"] = attachmentIDs
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/groups/"+url.PathEscape(groupID)+"/posts",
		body, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	turns := 0
	if len(response.Group.Posts) > 0 {
		turns = len(response.Group.Posts[len(response.Group.Posts)-1].Turns)
	}
	fmt.Fprintf(stdout, "Posted to room %s (%s): %d turn(s) queued.\n",
		response.Group.ID, response.Group.Name, turns)
	return 0
}

func uploadGroupAttachmentFile(c *client, groupID, path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("--attach requires a file path")
	}
	kind := imagex.KindForPath(path)
	var contentMime string
	switch kind {
	case imagex.PNG, imagex.JPEG, imagex.GIF, imagex.WebP:
		contentMime = imagex.MIME(kind)
	default:
		return "", fmt.Errorf("unsupported image type %q (use png, jpeg, gif, or webp)", path)
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("read attachment: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("attachment %q is a directory", path)
	}
	if info.Size() == 0 {
		return "", fmt.Errorf("attachment %q is empty", path)
	}
	if info.Size() > int64(protocol.MaxChatAttachmentBytes) {
		return "", fmt.Errorf("attachment %q exceeds %d bytes", path, protocol.MaxChatAttachmentBytes)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read attachment: %w", err)
	}
	query := url.Values{}
	query.Set("name", filepath.Base(path))
	endpoint := "/v1/bot/groups/" + url.PathEscape(groupID) + "/attachments?" + query.Encode()
	var response struct {
		Attachment cliBotAttachmentUpload `json:"attachment"`
	}
	if err := c.upload(context.Background(), endpoint, contentMime, data, &response, defaultTimeout); err != nil {
		return "", err
	}
	if strings.TrimSpace(response.Attachment.AttachmentID) == "" {
		return "", errors.New("attachment upload returned no attachmentId")
	}
	return response.Attachment.AttachmentID, nil
}

func resolveReplyModeBody(value, host string, loadRecords func() ([]cliBot, error)) (map[string]any, error) {
	trimmed := strings.TrimSpace(value)
	switch {
	case trimmed == "mentions":
		return map[string]any{"kind": "mentions"}, nil
	case trimmed == "all":
		return map[string]any{"kind": "all"}, nil
	case strings.HasPrefix(trimmed, "bot:"):
		ref := strings.TrimSpace(strings.TrimPrefix(trimmed, "bot:"))
		botID := ref
		if parsedHost, parsedBot, ok := strings.Cut(ref, "/"); ok && parsedHost != "" && parsedBot != "" {
			if host != "" && parsedHost != host {
				return nil, &usageError{msg: fmt.Sprintf("bot %q is not on host %q", ref, host)}
			}
			botID = parsedBot
		} else if !strings.HasPrefix(ref, "bot_") {
			all, err := loadRecords()
			if err != nil {
				return nil, err
			}
			record, err := resolveBotName(all, ref)
			if err != nil {
				return nil, err
			}
			botID = record.ID
		}
		return map[string]any{"kind": "bot", "botId": botID}, nil
	case trimmed == "bot":
		return nil, &usageError{msg: "use --reply-mode bot:<bot> to choose the default replier"}
	default:
		return nil, &usageError{msg: fmt.Sprintf("unknown --reply-mode %q (use mentions, all, or bot:<bot>)", trimmed)}
	}
}

func runGroupUpdate(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID   string
		name      string
		replyMode string
		haveName  bool
		haveMode  bool
		asJSON    bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group update <groupId> [--name <name>] [--reply-mode all|mentions|bot:<botId>] [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case isFlag(arg, "--name"):
			value, _, failed := requireFlagValue(args, &index, arg, "--name", stderr)
			if failed {
				return 2
			}
			name, haveName = value, true
		case isFlag(arg, "--reply-mode"):
			value, _, failed := requireFlagValue(args, &index, arg, "--reply-mode", stderr)
			if failed {
				return 2
			}
			replyMode, haveMode = value, true
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID != "" {
				usage(stderr)
				return 2
			}
			groupID = strings.TrimSpace(arg)
		}
	}
	if groupID == "" {
		usage(stderr)
		return 2
	}
	if !haveName && !haveMode {
		fmt.Fprintln(stderr, "icodectl: --name or --reply-mode is required")
		return 2
	}
	if haveName && strings.TrimSpace(name) == "" {
		fmt.Fprintln(stderr, "icodectl: --name cannot be empty")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	body := map[string]any{}
	if haveName {
		body["name"] = strings.TrimSpace(name)
	}
	if haveMode {
		modeBody, err := resolveReplyModeBody(replyMode, "", func() ([]cliBot, error) {
			return fetchBotRecords(c, "")
		})
		if err != nil {
			if isUsageError(err) {
				fmt.Fprintln(stderr, "icodectl:", err)
				return 2
			}
			return fail(stderr, err)
		}
		body["replyMode"] = modeBody
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodPatch,
		"/v1/bot/groups/"+url.PathEscape(groupID), body, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printGroupDetails(stdout, response.Group)
	return 0
}

func runGroupTurn(cfg config, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing group turn command (retry, steer, or send-now)")
		return 2
	}
	switch args[0] {
	case "retry", "steer", "send-now":
		return runGroupTurnOp(cfg, args[0], args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl group turn <retry|steer|send-now> <groupId> <turnId> [--json]")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown group turn command %q (use retry, steer, or send-now)\n", args[0])
		return 2
	}
}

func runGroupTurnOp(cfg config, operation string, args []string, stdout, stderr io.Writer) int {
	var (
		groupID string
		turnID  string
		asJSON  bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintf(w, "usage: icodectl group turn %s <groupId> <turnId> [--json]\n", operation)
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case arg == "--text" || strings.HasPrefix(arg, "--text="):
			fmt.Fprintln(stderr, "icodectl: --text is not supported for group turn in stage 2A (reserved for 2B)")
			return 2
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID == "" {
				groupID = strings.TrimSpace(arg)
			} else if turnID == "" {
				turnID = strings.TrimSpace(arg)
			} else {
				usage(stderr)
				return 2
			}
		}
	}
	if groupID == "" || turnID == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	path := "/v1/bot/groups/" + url.PathEscape(groupID) + "/turns/" + url.PathEscape(turnID) + "/" + operation
	var response struct {
		Group cliGroup `json:"group"`
	}
	if err := c.call(context.Background(), http.MethodPost, path, nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printGroupDetails(stdout, response.Group)
	return 0
}

func runGroupRespond(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		groupID   string
		requestID string
		answer    string
		haveReq   bool
		haveAns   bool
		asJSON    bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl group respond <groupId> --request <requestId> --answer <text> [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case isFlag(arg, "--request"):
			value, _, failed := requireFlagValue(args, &index, arg, "--request", stderr)
			if failed {
				return 2
			}
			requestID, haveReq = strings.TrimSpace(value), true
		case isFlag(arg, "--answer"):
			value, _, failed := requireFlagValue(args, &index, arg, "--answer", stderr)
			if failed {
				return 2
			}
			answer, haveAns = value, true
		case isFlag(arg, "--decision"):
			fmt.Fprintln(stderr, "icodectl: --decision (approve/deny) is not supported in stage 2A (reserved for 2B)")
			return 2
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if groupID != "" {
				usage(stderr)
				return 2
			}
			groupID = strings.TrimSpace(arg)
		}
	}
	if groupID == "" {
		usage(stderr)
		return 2
	}
	if !haveReq || requestID == "" {
		fmt.Fprintln(stderr, "icodectl: --request is required")
		return 2
	}
	answer = strings.TrimSpace(answer)
	if !haveAns || answer == "" {
		fmt.Fprintln(stderr, "icodectl: --answer is required")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Group cliGroup `json:"group"`
	}
	path := "/v1/bot/groups/" + url.PathEscape(groupID) + "/requests/" + url.PathEscape(requestID) + "/respond"
	if err := c.call(context.Background(), http.MethodPost, path,
		map[string]any{"answer": answer}, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	printGroupDetails(stdout, response.Group)
	return 0
}
