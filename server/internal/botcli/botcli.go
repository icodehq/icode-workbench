// Package botcli implements icodectl, the bot-scoped CLI injected into Bot
// chats for discovering repositories and dispatching repository workers.
package botcli

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"text/tabwriter"
	"time"
)

const (
	defaultTimeout = 30 * time.Second
	startTimeout   = 210 * time.Second
	maxPromptBytes = 1 << 20
)

type config struct {
	APIURL   string
	Token    string
	CAFile   string
	BotID    string
	ChatID   string
	Insecure bool
}

type worker struct {
	ID             string                `json:"id"`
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
	PendingRequest *workerPendingRequest `json:"pendingRequest,omitempty"`
	CreatedAt      time.Time             `json:"createdAt"`
	UpdatedAt      time.Time             `json:"updatedAt"`
	EndedAt        *time.Time            `json:"endedAt,omitempty"`
	CleanedAt      *time.Time            `json:"cleanedAt,omitempty"`
	AutoCleaned    bool                  `json:"autoCleaned,omitempty"`
}

type workerPendingRequest struct {
	RequestID       string          `json:"requestId"`
	Kind            string          `json:"kind"`
	Payload         json.RawMessage `json:"payload,omitempty"`
	PersonOnly      bool            `json:"personOnly,omitempty"`
	CoordinatorNote string          `json:"coordinatorNote,omitempty"`
}

type repoPreparation struct {
	State string `json:"state"`
}

type repo struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Path          string           `json:"path"`
	DefaultBranch string           `json:"defaultBranch"`
	Available     bool             `json:"available"`
	Problem       string           `json:"problem,omitempty"`
	Preparation   *repoPreparation `json:"preparation,omitempty"`
}

type repoHost struct {
	HostID string `json:"hostId"`
	Host   string `json:"hostName"`
	Online bool   `json:"online"`
	Repos  []repo `json:"repos"`
	Error  string `json:"error,omitempty"`
}

type apiError struct {
	Status  int
	Code    string
	Message string
}

func (e *apiError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("%s (%s)", e.Message, e.Code)
	}
	return e.Message
}

type client struct {
	base  *url.URL
	token string
	http  *http.Client
}

func loadConfig(getenv func(string) string) config {
	cfg := config{
		APIURL: strings.TrimSpace(getenv("ICODE_API_URL")),
		Token:  strings.TrimSpace(getenv("ICODE_BOT_TOKEN")),
		CAFile: strings.TrimSpace(getenv("ICODE_API_CA")),
		BotID:  strings.TrimSpace(getenv("ICODE_BOT_ID")),
		ChatID: strings.TrimSpace(getenv("ICODE_BOT_CHAT_ID")),
	}
	cfg.Insecure = strings.TrimSpace(getenv("ICODE_API_INSECURE")) == "1"
	return cfg
}

func newClient(cfg config) (*client, error) {
	if cfg.Token == "" {
		return nil, errors.New("ICODE_BOT_TOKEN is not set; run icodectl from inside an iCode Bot chat")
	}
	if cfg.APIURL == "" {
		return nil, errors.New("ICODE_API_URL is not set; run icodectl from inside an iCode Bot chat")
	}
	base, err := url.Parse(cfg.APIURL)
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" {
		return nil, fmt.Errorf("ICODE_API_URL is not a valid http(s) URL")
	}
	if base.Scheme == "http" && !cfg.Insecure && !isLoopbackHost(base.Hostname()) {
		return nil, errors.New("refusing to send the bot token over plaintext HTTP to a non-loopback host")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if base.Scheme == "https" {
		tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
		if cfg.Insecure {
			tlsConfig.InsecureSkipVerify = true
		}
		if cfg.CAFile != "" {
			pem, readErr := os.ReadFile(cfg.CAFile)
			if readErr != nil {
				return nil, fmt.Errorf("read ICODE_API_CA: %w", readErr)
			}
			roots, poolErr := x509.SystemCertPool()
			if poolErr != nil || roots == nil {
				roots = x509.NewCertPool()
			}
			if !roots.AppendCertsFromPEM(pem) {
				return nil, errors.New("ICODE_API_CA does not contain a PEM certificate")
			}
			tlsConfig.RootCAs = roots
		}
		transport.TLSClientConfig = tlsConfig
	}
	return &client{
		base:  base,
		token: cfg.Token,
		http:  &http.Client{Transport: transport},
	}, nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (c *client) endpoint(path string) string {
	u := *c.base
	basePath := strings.TrimRight(u.Path, "/")
	rawPath := path
	rawQuery := ""
	if before, after, ok := strings.Cut(path, "?"); ok {
		rawPath, rawQuery = before, after
	}
	u.Path = basePath + rawPath
	u.RawQuery = rawQuery
	u.Fragment = ""
	return u.String()
}

func (c *client) call(ctx context.Context, method, path string, body, out any, timeout time.Duration) error {
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(callCtx, method, c.endpoint(path), reader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return c.perform(req, timeout, out)
}

// upload posts raw bytes (a room image attachment) with an explicit media
// type and decodes the JSON response.
func (c *client) upload(ctx context.Context, path, contentType string, body []byte, out any, timeout time.Duration) error {
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(callCtx, http.MethodPost, c.endpoint(path), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", contentType)
	return c.perform(req, timeout, out)
}

func (c *client) perform(req *http.Request, timeout time.Duration, out any) error {
	resp, err := c.http.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return fmt.Errorf("request timed out after %s", timeout)
		}
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var envelope struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(data, &envelope)
		message := strings.TrimSpace(envelope.Error.Message)
		if message == "" {
			message = strings.TrimSpace(string(data))
		}
		if message == "" {
			message = resp.Status
		}
		return &apiError{Status: resp.StatusCode, Code: envelope.Error.Code, Message: message}
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("unexpected API response: %w", err)
		}
	}
	return nil
}

// Run executes one icodectl invocation and returns its process exit code.
func Run(version string, args []string, getenv func(string) string, stdin io.Reader, stdout, stderr io.Writer) int {
	for _, arg := range args {
		if arg == "--version" || arg == "-v" || arg == "version" {
			fmt.Fprintln(stdout, version)
			return 0
		}
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		printUsage(stdout)
		return 0
	}
	cfg := loadConfig(getenv)
	switch args[0] {
	case "repo":
		return runRepo(cfg, args[1:], stdout, stderr)
	case "worker":
		return runWorker(cfg, args[1:], stdin, stdout, stderr)
	case "bot":
		return runBot(cfg, args[1:], stdin, stdout, stderr)
	case "group":
		return runGroup(cfg, args[1:], stdout, stderr)
	case "layout":
		return runLayout(cfg, args[1:], stdout, stderr)
	case "me":
		return runMe(cfg, args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "icodectl: unknown command %q\n\n", args[0])
		printUsage(stderr)
		return 2
	}
}

func printUsage(w io.Writer) {
	fmt.Fprint(w, `icodectl — dispatch and follow repository work from an iCode Bot.

usage: icodectl <command> [options]

commands:
  repo list                         List repositories on connected hosts
  worker start --repo <host>/<repo> --title <title> --prompt <brief>
                                    Start a worker in a new worktree on the repo host
                                    (add --worktree <id|branch:name> to reuse one)
  worker list                       List this Bot's workers
  worker show <id>                  Show one worker's details
  worker read <id>                  Print a worker's latest report
  worker send <id> --prompt <text>  Send a follow-up to a worker
  worker stop <id>                  Stop a running worker
  worker cleanup <id> [--delete-branch]
                                    Clean up a finished worker's worktree and session
  worker answer <id> --request <req> --answer <text> [--reason <why>]
                                    Answer a waiting worker question
  worker approve <id> --request <req> --reason <why>
                                    Allow once when coordinator approvals are on
  worker deny <id> --request <req> --reason <why>
                                    Deny a waiting worker permission request
  worker defer <id> --request <req> --reason <why>
                                    Leave a worker request for the person
  me                                Show this Bot's management capability, quotas, and lineage
  bot list [--host <hostId>]        List bots on this host
  bot show <hostId>/<botId>         Show one bot's public metadata
  bot create --host <hostId> --name <name> [--role <role>]
             [--instructions <text> | --instructions-file <path>]
             [--harness <h>] [--model <m>] [--provider <p>]
             [--permission-mode <m>]
                                    Recruit a new bot within the supervisor's ceiling
  bot update <hostId>/<botId> [--name <name>] [--role <role>]
             [--instructions <text> | --instructions-file <path>]
             [--model <model>]
                                    Edit a bot's name, role, instructions, or model
  bot chats <hostId>/<botId>        List a bot's chats (own host, read-only)
  bot read <hostId>/<botId> --chat <chatId> [--limit <n>]
                                    Read a bot's chat messages (read-only)
  group list [--host <hostId>]      List group rooms on this host
  group show <groupId>              Show one room and its posts
  group create --host <hostId> --name <name> [--members <bot>[,<bot>…]]
               [--reply-mode <mode>]
                                    Create a room (bot refs are <hostId>/<botId> or names)
  group update <groupId> [--name <name>] [--reply-mode <mode>]
                                    Rename a room or change who replies
  group add-member <groupId> <bot>  Add a bot to a room
  group remove-member <groupId> <memberId>
                                    Remove a member with no active work
  group post <groupId> --text <text> [--mention <bot>…] [--attach <path>…]
                                    Post to a room as this bot (images as attachments)
  group turn retry|steer|send-now <groupId> <turnId>
                                    Retry, steer, or send a queued room turn now
  group respond <groupId> --request <requestId> --answer <text>
                                    Answer a room member's question (answer only)
  layout show [--json]              Show the Bots sidebar folders and order
  layout move <bot|group> --folder <name|root> [--after <ref> | --before <ref> | --first | --last]
                                    Move a bot or group chat into a folder or reorder it
  layout folder create <name> [--icon <icon>]
                                    Create a Bots sidebar folder
  layout folder rename <old> <new>  Rename a folder
  layout folder icon <name> <icon>  Set or clear a folder icon (default clears)
  layout folder move <name> [--after <ref> | --before <ref> | --first | --last]
                                    Reorder a folder in the root
  layout folder delete <name>       Delete a folder; members return to root in place
  version                           Print the icodectl version

worker start options:
  --repo <hostId>/<repoId>   Target repository (required; or use --host with --repo <repoId>)
  --host <hostId>            Host ID when --repo is a bare repository ID
  --title <text>             Short title shown in the UI (defaults to the first prompt line)
  --prompt <text>            Complete task brief (use --prompt - to read stdin)
  --prompt-file <path>       Read the task brief from a file (- for stdin)
  --branch <name>            Optional new branch name (default icode/<title-slug>)
  --base <ref>               Optional base ref (default repository default branch)
  --worktree <id|branch:name>
                             Start in an existing managed worktree instead of creating one
  --json                     Print the raw JSON response

Common options:
  --json                     Print the raw JSON response
`)
}

func newFlagSet(name string, stderr io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {}
	return fs
}

func printJSON(w io.Writer, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(w, string(data))
	return err
}

func fail(stderr io.Writer, err error) int {
	fmt.Fprintln(stderr, "icodectl:", err)
	return 1
}

func runRepo(cfg config, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing repo command (try `icodectl repo list`)")
		return 2
	}
	switch args[0] {
	case "list":
		return runRepoList(cfg, args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl repo list [--json]")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown repo command %q\n", args[0])
		return 2
	}
}

func runRepoList(cfg config, args []string, stdout, stderr io.Writer) int {
	fs := newFlagSet("repo list", stderr)
	asJSON := fs.Bool("json", false, "print JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Hosts []repoHost `json:"hosts"`
	}
	if err := c.call(context.Background(), http.MethodGet, "/v1/bot/repos", nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if len(response.Hosts) == 0 {
		fmt.Fprintln(stdout, "No hosts are connected.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	for _, host := range response.Hosts {
		name := host.Host
		if name == "" {
			name = host.HostID
		}
		if !host.Online {
			fmt.Fprintf(tw, "%s (%s)\tOFFLINE\t%s\n", name, host.HostID, nonEmpty(host.Error, "host is offline"))
			continue
		}
		if host.Error != "" {
			fmt.Fprintf(tw, "%s (%s)\tERROR\t%s\n", name, host.HostID, host.Error)
			continue
		}
		if len(host.Repos) == 0 {
			fmt.Fprintf(tw, "%s (%s)\tNO REPOSITORIES\t\n", name, host.HostID)
			continue
		}
		for _, repo := range host.Repos {
			state := "ready"
			if !repo.Available {
				state = nonEmpty(repo.Problem, "unavailable")
			} else if repo.Preparation != nil && repo.Preparation.State != "ready" {
				state = nonEmpty(repo.Preparation.State, "preparing")
			}
			branch := repo.DefaultBranch
			if branch == "" {
				branch = "?"
			}
			fmt.Fprintf(tw, "%s (%s)\t%s\t%s\t%s\tdefault: %s\n",
				name, host.HostID, repo.ID, repo.Name, repo.Path, branch)
			if state != "ready" {
				fmt.Fprintf(tw, "\t%s\t%s\n", "", state)
			}
		}
	}
	_ = tw.Flush()
	return 0
}

func runWorker(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "icodectl: missing worker command (try `icodectl worker list`)")
		return 2
	}
	switch args[0] {
	case "start":
		return runWorkerStart(cfg, args[1:], stdin, stdout, stderr)
	case "list":
		return runWorkerList(cfg, args[1:], stdout, stderr)
	case "show":
		return runWorkerGet(cfg, "show", args[1:], stdout, stderr)
	case "read":
		return runWorkerGet(cfg, "read", args[1:], stdout, stderr)
	case "send":
		return runWorkerSend(cfg, args[1:], stdin, stdout, stderr)
	case "stop":
		return runWorkerStop(cfg, args[1:], stdout, stderr)
	case "cleanup":
		return runWorkerCleanup(cfg, args[1:], stdout, stderr)
	case "answer":
		return runWorkerRespond(cfg, "answer", args[1:], stdout, stderr)
	case "approve":
		return runWorkerRespond(cfg, "approve", args[1:], stdout, stderr)
	case "deny":
		return runWorkerRespond(cfg, "deny", args[1:], stdout, stderr)
	case "defer":
		return runWorkerRespond(cfg, "defer", args[1:], stdout, stderr)
	case "help", "--help", "-h":
		fmt.Fprintln(stdout, "usage: icodectl worker <start|list|show|read|send|stop|cleanup|answer|approve|deny|defer> ...")
		return 0
	default:
		fmt.Fprintf(stderr, "icodectl: unknown worker command %q\n", args[0])
		return 2
	}
}

func readPrompt(prompt, promptFile string, stdin io.Reader) (string, error) {
	prompt = strings.TrimSpace(prompt)
	promptFile = strings.TrimSpace(promptFile)
	if prompt != "" && promptFile != "" {
		return "", errors.New("use either --prompt or --prompt-file, not both")
	}
	if promptFile != "" {
		if promptFile == "-" {
			data, err := io.ReadAll(io.LimitReader(stdin, maxPromptBytes+1))
			if err != nil {
				return "", err
			}
			if len(data) > maxPromptBytes {
				return "", errors.New("prompt is too large")
			}
			return strings.TrimSpace(string(data)), nil
		}
		data, err := os.ReadFile(promptFile)
		if err != nil {
			return "", fmt.Errorf("read prompt file: %w", err)
		}
		if len(data) > maxPromptBytes {
			return "", errors.New("prompt is too large")
		}
		return strings.TrimSpace(string(data)), nil
	}
	if prompt == "-" {
		data, err := io.ReadAll(io.LimitReader(stdin, maxPromptBytes+1))
		if err != nil {
			return "", err
		}
		if len(data) > maxPromptBytes {
			return "", errors.New("prompt is too large")
		}
		return strings.TrimSpace(string(data)), nil
	}
	return prompt, nil
}

func deriveTitle(prompt string) string {
	for _, line := range strings.Split(prompt, "\n") {
		line = strings.TrimSpace(strings.TrimLeft(line, "#>*- "))
		if line == "" {
			continue
		}
		runes := []rune(line)
		if len(runes) > 60 {
			return string(runes[:60]) + "…"
		}
		return line
	}
	return "Worker"
}

func splitRepoRef(host, repoRef string) (string, string, error) {
	repoRef = strings.TrimSpace(repoRef)
	host = strings.TrimSpace(host)
	if repoRef == "" {
		return "", "", errors.New("--repo is required (for example --repo <hostId>/<repoId>)")
	}
	if h, r, ok := strings.Cut(repoRef, "/"); ok {
		if h == "" || r == "" || strings.Contains(r, "/") {
			return "", "", errors.New("--repo must be <hostId>/<repoId>")
		}
		return h, r, nil
	}
	if host == "" {
		return "", "", errors.New("--repo must be <hostId>/<repoId> (or pass --host with a bare repository ID)")
	}
	return host, repoRef, nil
}

func runWorkerStart(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := newFlagSet("worker start", stderr)
	repoRef := fs.String("repo", "", "repository as <hostId>/<repoId>")
	host := fs.String("host", "", "host ID when --repo is a bare repository ID")
	title := fs.String("title", "", "short title")
	promptFlag := fs.String("prompt", "", "task brief")
	promptFile := fs.String("prompt-file", "", "read task brief from a file")
	branch := fs.String("branch", "", "new branch name")
	base := fs.String("base", "", "base ref")
	worktree := fs.String("worktree", "", "existing managed worktree ID or branch:<name>")
	asJSON := fs.Bool("json", false, "print JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	worktreeSpec := strings.TrimSpace(*worktree)
	if worktreeSpec != "" && (strings.TrimSpace(*branch) != "" || strings.TrimSpace(*base) != "") {
		fmt.Fprintln(stderr, "icodectl: use either --worktree or --branch/--base, not both")
		return 2
	}
	hostID, repoID, err := splitRepoRef(*host, *repoRef)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	prompt, err := readPrompt(*promptFlag, *promptFile, stdin)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if prompt == "" {
		fmt.Fprintln(stderr, "icodectl: a task brief is required (--prompt or --prompt-file)")
		return 2
	}
	resolvedTitle := strings.TrimSpace(*title)
	if resolvedTitle == "" {
		resolvedTitle = deriveTitle(prompt)
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	body := map[string]any{
		"hostId": hostID, "repoId": repoID, "title": resolvedTitle, "prompt": prompt,
	}
	if strings.TrimSpace(*branch) != "" {
		body["branch"] = strings.TrimSpace(*branch)
	}
	if strings.TrimSpace(*base) != "" {
		body["baseRef"] = strings.TrimSpace(*base)
	}
	if worktreeSpec != "" {
		body["worktree"] = worktreeSpec
	}
	var response struct {
		Worker worker `json:"worker"`
	}
	if err := c.call(context.Background(), http.MethodPost, "/v1/bot/workers", body, &response, startTimeout); err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	w := response.Worker
	fmt.Fprintf(stdout, "Started worker %s: %s\n", w.ID, w.Title)
	fmt.Fprintf(stdout, "  repo: %s/%s", w.HostID, w.RepoID)
	if w.RepoName != "" {
		fmt.Fprintf(stdout, " (%s)", w.RepoName)
	}
	fmt.Fprintln(stdout)
	if w.Branch != "" {
		fmt.Fprintf(stdout, "  branch: %s\n", w.Branch)
	}
	if w.Placement == "existing" {
		fmt.Fprintln(stdout, "  placement: existing worktree (shared)")
	}
	if w.WorktreePath != "" {
		fmt.Fprintf(stdout, "  worktree: %s\n", w.WorktreePath)
	}
	if w.SessionID != "" {
		fmt.Fprintf(stdout, "  session: %s\n", w.SessionID)
	}
	fmt.Fprintf(stdout, "Status: %s. Its report will be delivered to this chat when it finishes.\n", w.Status)
	fmt.Fprintf(stdout, "Use `$ICODE_CLI_COMMAND worker read %s` to check on demand.\n", w.ID)
	return 0
}

func runWorkerList(cfg config, args []string, stdout, stderr io.Writer) int {
	fs := newFlagSet("worker list", stderr)
	asJSON := fs.Bool("json", false, "print JSON")
	limit := fs.Int("limit", 50, "maximum rows")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	path := fmt.Sprintf("/v1/bot/workers?limit=%d", *limit)
	var response struct {
		Workers []worker `json:"workers"`
	}
	if err := c.call(context.Background(), http.MethodGet, path, nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if *asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	if len(response.Workers) == 0 {
		fmt.Fprintln(stdout, "No workers yet. Start one with `icodectl worker start --repo <hostId>/<repoId> --title <title> --prompt <brief>`.")
		return 0
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tSTATUS\tTITLE\tREPO\tHOST\tUPDATED")
	for _, w := range response.Workers {
		status := w.Status
		if w.WaitReason != "" && w.Status == "waiting" {
			status += "(" + w.WaitReason + ")"
		}
		repoLabel := w.HostID + "/" + w.RepoName
		if w.RepoName == "" {
			repoLabel = w.HostID + "/" + w.RepoID
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", w.ID, status, w.Title, repoLabel,
			nonEmpty(w.HostName, w.HostID), w.UpdatedAt.Local().Format("2006-01-02 15:04"))
	}
	_ = tw.Flush()
	return 0
}

func runWorkerGet(cfg config, mode string, args []string, stdout, stderr io.Writer) int {
	var (
		asJSON bool
		id     string
	)
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "--json=true":
			asJSON = true
		case arg == "--json=false":
			asJSON = false
		case arg == "-h" || arg == "--help":
			fmt.Fprintf(stdout, "usage: icodectl worker %s <workerId> [--json]\n", mode)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if id != "" {
				fmt.Fprintf(stderr, "icodectl: usage: icodectl worker %s <workerId>\n", mode)
				return 2
			}
			id = strings.TrimSpace(arg)
		}
	}
	if id == "" {
		fmt.Fprintf(stderr, "icodectl: usage: icodectl worker %s <workerId>\n", mode)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Worker worker `json:"worker"`
	}
	if err := c.call(context.Background(), http.MethodGet,
		"/v1/bot/workers/"+url.PathEscape(id), nil, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	w := response.Worker
	if mode == "show" {
		printWorkerDetails(stdout, w)
		return 0
	}
	printWorkerReport(stdout, w)
	return 0
}

func printWorkerDetails(out io.Writer, value worker) {
	fmt.Fprintf(out, "Worker %s — %s\n", value.ID, value.Title)
	fmt.Fprintf(out, "Status: %s", value.Status)
	if value.WaitReason != "" && value.Status == "waiting" {
		fmt.Fprintf(out, " (%s)", value.WaitReason)
	}
	fmt.Fprintln(out)
	fmt.Fprintf(out, "Repo: %s/%s", value.HostID, value.RepoName)
	if value.RepoName == "" {
		fmt.Fprintf(out, " (%s)", value.RepoID)
	}
	fmt.Fprintf(out, " · host %s", nonEmpty(value.HostName, value.HostID))
	if !value.HostOnline {
		fmt.Fprint(out, " (offline)")
	}
	fmt.Fprintln(out)
	if value.Branch != "" {
		fmt.Fprintf(out, "Branch: %s\n", value.Branch)
	}
	if value.Placement != "" {
		fmt.Fprintf(out, "Placement: %s\n", value.Placement)
	}
	if value.WorktreePath != "" {
		fmt.Fprintf(out, "Worktree: %s\n", value.WorktreePath)
	}
	if value.WorktreeID != "" {
		fmt.Fprintf(out, "Worktree ID: %s\n", value.WorktreeID)
	}
	if value.SessionID != "" {
		fmt.Fprintf(out, "Session: %s\n", value.SessionID)
	}
	if value.Error != "" {
		fmt.Fprintf(out, "Error: %s\n", value.Error)
	}
	fmt.Fprintf(out, "Created: %s\n", value.CreatedAt.Local().Format(time.RFC3339))
	fmt.Fprintf(out, "Updated: %s\n", value.UpdatedAt.Local().Format(time.RFC3339))
	if value.EndedAt != nil {
		fmt.Fprintf(out, "Ended: %s\n", value.EndedAt.Local().Format(time.RFC3339))
	}
	printWorkerPendingRequest(out, value.PendingRequest)
	fmt.Fprintf(out, "\nTask brief:\n%s\n", value.Prompt)
}

func printWorkerPendingRequest(w io.Writer, pending *workerPendingRequest) {
	if pending == nil {
		return
	}
	fmt.Fprintf(w, "\nPending request: %s (%s)\n", pending.RequestID, pending.Kind)
	if pending.PersonOnly {
		fmt.Fprintln(w, "Person only: yes (a person must respond)")
	}
	if pending.CoordinatorNote != "" {
		fmt.Fprintf(w, "Coordinator note: %s\n", pending.CoordinatorNote)
	}
	if len(pending.Payload) > 0 {
		fmt.Fprintf(w, "Details: %s\n", string(pending.Payload))
	}
}

func printWorkerReport(w io.Writer, value worker) {
	fmt.Fprintf(w, "Worker %s — %s\n", value.ID, value.Title)
	fmt.Fprintf(w, "Status: %s", value.Status)
	if value.WaitReason != "" && value.Status == "waiting" {
		fmt.Fprintf(w, " (%s)", value.WaitReason)
	}
	fmt.Fprintln(w)
	if value.Error != "" {
		fmt.Fprintf(w, "Error: %s\n", value.Error)
	}
	fmt.Fprintf(w, "Repo: %s/%s · branch %s · session %s\n\n",
		value.HostID, nonEmpty(value.RepoName, value.RepoID), nonEmpty(value.Branch, "?"), nonEmpty(value.SessionID, "?"))
	printWorkerPendingRequest(w, value.PendingRequest)
	report := strings.TrimSpace(value.Report)
	switch {
	case report != "":
		fmt.Fprintln(w, report)
	case value.Status == "running" || value.Status == "starting":
		fmt.Fprintln(w, "The worker is still running. No report yet.")
	case value.Status == "waiting":
		fmt.Fprintln(w, "The worker is waiting for input in its session. No report yet.")
	case value.Status == "stopped":
		fmt.Fprintln(w, "The worker was stopped before producing a report.")
	default:
		fmt.Fprintln(w, "No report was recorded.")
	}
}

func runWorkerSend(cfg config, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	var (
		id         string
		promptFlag string
		promptFile string
		asJSON     bool
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl worker send <workerId> --prompt <text> [--json]")
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--prompt="):
			promptFlag = strings.TrimPrefix(arg, "--prompt=")
		case arg == "--prompt" || arg == "-prompt":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --prompt requires a value")
				return 2
			}
			index++
			promptFlag = args[index]
		case strings.HasPrefix(arg, "--prompt-file="):
			promptFile = strings.TrimPrefix(arg, "--prompt-file=")
		case arg == "--prompt-file":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --prompt-file requires a value")
				return 2
			}
			index++
			promptFile = args[index]
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if id != "" {
				usage(stderr)
				return 2
			}
			id = strings.TrimSpace(arg)
		}
	}
	if id == "" {
		usage(stderr)
		return 2
	}
	prompt, err := readPrompt(promptFlag, promptFile, stdin)
	if err != nil {
		fmt.Fprintln(stderr, "icodectl:", err)
		return 2
	}
	if prompt == "" {
		fmt.Fprintln(stderr, "icodectl: --prompt (or --prompt-file) is required")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Worker worker `json:"worker"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/workers/"+url.PathEscape(id)+"/send",
		map[string]any{"prompt": prompt}, &response, startTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	fmt.Fprintf(stdout, "Sent follow-up to worker %s (%s). Its report will be delivered to this chat when it finishes.\n",
		response.Worker.ID, response.Worker.Status)
	return 0
}

func runWorkerStop(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		asJSON bool
		id     string
	)
	for _, arg := range args {
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "-h" || arg == "--help":
			fmt.Fprintln(stdout, "usage: icodectl worker stop <workerId> [--json]")
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if id != "" {
				fmt.Fprintln(stderr, "icodectl: usage: icodectl worker stop <workerId>")
				return 2
			}
			id = strings.TrimSpace(arg)
		}
	}
	if id == "" {
		fmt.Fprintln(stderr, "icodectl: usage: icodectl worker stop <workerId>")
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Worker worker `json:"worker"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/workers/"+url.PathEscape(id)+"/stop", map[string]any{}, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	fmt.Fprintf(stdout, "Worker %s is %s.\n", response.Worker.ID, response.Worker.Status)
	return 0
}

func runWorkerCleanup(cfg config, args []string, stdout, stderr io.Writer) int {
	var (
		asJSON       bool
		deleteBranch bool
		id           string
	)
	usage := func(w io.Writer) {
		fmt.Fprintln(w, "usage: icodectl worker cleanup <workerId> [--delete-branch] [--json]")
	}
	for _, arg := range args {
		switch {
		case arg == "--json":
			asJSON = true
		case arg == "--delete-branch":
			deleteBranch = true
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if id != "" {
				usage(stderr)
				return 2
			}
			id = strings.TrimSpace(arg)
		}
	}
	if id == "" {
		usage(stderr)
		return 2
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Worker   worker   `json:"worker"`
		Warnings []string `json:"warnings,omitempty"`
	}
	body := map[string]any{"deleteBranch": deleteBranch}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/workers/"+url.PathEscape(id)+"/cleanup", body, &response, defaultTimeout); err != nil {
		var apiErr *apiError
		if errors.As(err, &apiErr) && apiErr.Status == http.StatusBadRequest &&
			strings.Contains(strings.ToLower(apiErr.Message), "still active") {
			fmt.Fprintln(stderr, "icodectl:", err)
			fmt.Fprintf(stderr, "icodectl: worker is still active — stop it first with: icodectl worker stop %s\n", id)
			return 1
		}
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	w := response.Worker
	if w.Title != "" {
		fmt.Fprintf(stdout, "Cleaned up worker %s (%s).\n", w.ID, w.Title)
	} else {
		fmt.Fprintf(stdout, "Cleaned up worker %s.\n", w.ID)
	}
	if deleteBranch && len(response.Warnings) == 0 && w.Branch != "" {
		fmt.Fprintf(stdout, "Branch %s deleted.\n", w.Branch)
	}
	for _, warning := range response.Warnings {
		fmt.Fprintf(stdout, "Warning: %s\n", warning)
	}
	return 0
}

func runWorkerRespond(cfg config, action string, args []string, stdout, stderr io.Writer) int {
	var (
		id        string
		requestID string
		answer    string
		reason    string
		asJSON    bool
	)
	usage := func(w io.Writer) {
		if action == "answer" {
			fmt.Fprintln(w, "usage: icodectl worker answer <workerId> --request <requestId> --answer <text> [--reason <why>] [--json]")
			return
		}
		fmt.Fprintf(w, "usage: icodectl worker %s <workerId> --request <requestId> --reason <why> [--json]\n", action)
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		switch {
		case arg == "--json":
			asJSON = true
		case strings.HasPrefix(arg, "--request="):
			requestID = strings.TrimPrefix(arg, "--request=")
		case arg == "--request":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --request requires a value")
				return 2
			}
			index++
			requestID = args[index]
		case strings.HasPrefix(arg, "--answer="):
			answer = strings.TrimPrefix(arg, "--answer=")
		case arg == "--answer":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --answer requires a value")
				return 2
			}
			index++
			answer = args[index]
		case strings.HasPrefix(arg, "--reason="):
			reason = strings.TrimPrefix(arg, "--reason=")
		case arg == "--reason":
			if index+1 >= len(args) {
				fmt.Fprintln(stderr, "icodectl: --reason requires a value")
				return 2
			}
			index++
			reason = args[index]
		case arg == "-h" || arg == "--help":
			usage(stdout)
			return 0
		case strings.HasPrefix(arg, "-"):
			fmt.Fprintf(stderr, "icodectl: unknown option %q\n", arg)
			return 2
		default:
			if id != "" {
				usage(stderr)
				return 2
			}
			id = strings.TrimSpace(arg)
		}
	}
	if id == "" || strings.TrimSpace(requestID) == "" {
		usage(stderr)
		return 2
	}
	if action == "answer" && strings.TrimSpace(answer) == "" {
		fmt.Fprintln(stderr, "icodectl: --answer is required")
		return 2
	}
	if (action == "approve" || action == "deny") && strings.TrimSpace(reason) == "" {
		fmt.Fprintln(stderr, "icodectl: --reason is required")
		return 2
	}
	body := map[string]any{"requestId": strings.TrimSpace(requestID)}
	if action == "answer" {
		body["answer"] = strings.TrimSpace(answer)
	}
	if strings.TrimSpace(reason) != "" {
		body["reason"] = strings.TrimSpace(reason)
	}
	c, err := newClient(cfg)
	if err != nil {
		return fail(stderr, err)
	}
	var response struct {
		Worker worker `json:"worker"`
	}
	if err := c.call(context.Background(), http.MethodPost,
		"/v1/bot/workers/"+url.PathEscape(id)+"/"+action, body, &response, defaultTimeout); err != nil {
		return fail(stderr, err)
	}
	if asJSON {
		if err := printJSON(stdout, response); err != nil {
			return fail(stderr, err)
		}
		return 0
	}
	switch action {
	case "answer":
		fmt.Fprintf(stdout, "Answered worker %s. It is now %s.\n", response.Worker.ID, response.Worker.Status)
	case "approve":
		fmt.Fprintf(stdout, "Approved once for worker %s. It is now %s.\n", response.Worker.ID, response.Worker.Status)
	case "deny":
		fmt.Fprintf(stdout, "Denied worker %s. It is now %s.\n", response.Worker.ID, response.Worker.Status)
	default:
		fmt.Fprintf(stdout, "Left worker %s for the person to answer.\n", response.Worker.ID)
	}
	return 0
}

func nonEmpty(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return value
}
