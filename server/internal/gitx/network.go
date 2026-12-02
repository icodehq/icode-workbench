package gitx

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// Remote is one configured remote.
type Remote struct {
	Name     string
	FetchURL string
	PushURL  string
}

// Redacted returns a copy with URL credentials removed.
func (r Remote) Redacted() Remote {
	return Remote{Name: r.Name, FetchURL: redactCredentials(r.FetchURL), PushURL: redactCredentials(r.PushURL)}
}

// FetchInput fetches one remote. Prune defaults to true.
type FetchInput struct {
	Name    string
	NoPrune bool
}

// TrackingFetchInput fetches one remote branch into its tracking ref.
type TrackingFetchInput struct {
	Remote string
	Branch string
}

// PullOptions controls pull.
type PullOptions struct {
	Rebase bool
}

// PushOptions controls push.
type PushOptions struct{}

// PublishOptions controls publish (push -u).
type PublishOptions struct{}

// PushToInput pushes a local branch to a chosen remote branch.
type PushToInput struct {
	Remote       string
	LocalBranch  string
	RemoteBranch string
}

// UpstreamResult reports the branch/upstream after a sync operation.
type UpstreamResult struct {
	Branch       string
	Upstream     string
	Remote       string
	RemoteBranch string
}

var remoteNameInvalid = regexp.MustCompile(`[\x00-\x20\x7f~^:?*\[\\]`)

func validateRemoteName(name string) error {
	if len(name) < 1 || len(name) > 255 {
		return fmt.Errorf("%w: remote name length", ErrInvalidArgument)
	}
	if name != strings.TrimSpace(name) {
		return fmt.Errorf("%w: remote name has surrounding whitespace", ErrInvalidArgument)
	}
	if strings.HasPrefix(name, "-") || strings.HasPrefix(name, "refs/") {
		return fmt.Errorf("%w: remote name %q", ErrInvalidArgument, name)
	}
	if name == "." || name == ".." || strings.Contains(name, "..") || strings.Contains(name, "@{") {
		return fmt.Errorf("%w: remote name %q", ErrInvalidArgument, name)
	}
	if remoteNameInvalid.MatchString(name) {
		return fmt.Errorf("%w: remote name %q", ErrInvalidArgument, name)
	}
	if strings.HasSuffix(name, "/") || strings.HasSuffix(name, ".") || strings.HasSuffix(name, ".lock") {
		return fmt.Errorf("%w: remote name %q", ErrInvalidArgument, name)
	}
	return nil
}

func validateRemoteURL(url string) error {
	if url == "" || len(url) > 2048 || url != strings.TrimSpace(url) {
		return fmt.Errorf("%w: remote URL", ErrInvalidArgument)
	}
	if strings.HasPrefix(url, "-") {
		return fmt.Errorf("%w: remote URL", ErrInvalidArgument)
	}
	for _, r := range url {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("%w: remote URL contains control characters", ErrInvalidArgument)
		}
	}
	lower := strings.ToLower(url)
	if strings.HasPrefix(lower, "ext::") || strings.HasPrefix(lower, "fd::") {
		return fmt.Errorf("%w: remote URL scheme is not allowed", ErrInvalidArgument)
	}
	return nil
}

// Remotes lists configured remotes.
func (r *Repository) Remotes(ctx context.Context) ([]Remote, error) {
	out, err := r.engine.runText(ctx, r.root, r.engine.cmd(ClassObserve, "remote", "remote", "-v"))
	if err != nil {
		return nil, err
	}
	byName := make(map[string]*Remote)
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSuffix(line, "\r")
		tab := strings.LastIndex(line, "\t")
		if tab < 0 {
			continue
		}
		name := line[:tab]
		rest := line[tab+1:]
		switch {
		case strings.HasSuffix(rest, " (fetch)"):
			url := strings.TrimSuffix(rest, " (fetch)")
			remote := byName[name]
			if remote == nil {
				remote = &Remote{Name: name}
				byName[name] = remote
			}
			if remote.FetchURL == "" {
				remote.FetchURL = url
			}
		case strings.HasSuffix(rest, " (push)"):
			url := strings.TrimSuffix(rest, " (push)")
			remote := byName[name]
			if remote == nil {
				remote = &Remote{Name: name}
				byName[name] = remote
			}
			if remote.PushURL == "" {
				remote.PushURL = url
			}
		}
	}
	remotes := make([]Remote, 0, len(byName))
	for _, remote := range byName {
		remotes = append(remotes, *remote)
	}
	sort.Slice(remotes, func(i, j int) bool { return remotes[i].Name < remotes[j].Name })
	return remotes, nil
}

func (r *Repository) remoteNames(ctx context.Context) ([]string, error) {
	remotes, err := r.Remotes(ctx)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(remotes))
	for _, remote := range remotes {
		names = append(names, remote.Name)
	}
	return names, nil
}

func (r *Repository) requireRemote(ctx context.Context, name string) error {
	names, err := r.remoteNames(ctx)
	if err != nil {
		return err
	}
	for _, existing := range names {
		if existing == name {
			return nil
		}
	}
	return fmt.Errorf("%w: %s", ErrNoRemote, name)
}

// RemoteInput adds or updates a remote.
type RemoteInput struct {
	Name string
	URL  string
}

// AddRemote adds a remote under the repository queue.
func (r *Repository) AddRemote(ctx context.Context, in RemoteInput) error {
	if err := validateRemoteName(in.Name); err != nil {
		return err
	}
	if err := validateRemoteURL(in.URL); err != nil {
		return err
	}
	if err := r.CheckRefFormat(ctx, in.Name, true); err != nil {
		return err
	}
	if err := r.requireRemote(ctx, in.Name); err == nil {
		return fmt.Errorf("%w: remote %q already exists", ErrInvalidArgument, in.Name)
	} else if !errors.Is(err, ErrNoRemote) {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "remote add", "remote", "add", "--", in.Name, in.URL))
	return err
}

// SetRemoteURL changes an existing remote's URL.
func (r *Repository) SetRemoteURL(ctx context.Context, in RemoteInput) error {
	if err := validateRemoteName(in.Name); err != nil {
		return err
	}
	if err := validateRemoteURL(in.URL); err != nil {
		return err
	}
	if err := r.requireRemote(ctx, in.Name); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "remote set-url", "remote", "set-url", "--", in.Name, in.URL))
	return err
}

// RemoveRemote removes a remote under the repository queue.
func (r *Repository) RemoveRemote(ctx context.Context, name string) error {
	if err := validateRemoteName(name); err != nil {
		return err
	}
	if err := r.requireRemote(ctx, name); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "remote remove", "remote", "remove", "--", name))
	return err
}

// Fetch fetches a remote with progress.
func (r *Repository) Fetch(ctx context.Context, in FetchInput, progress ProgressFunc) error {
	if err := validateRemoteName(in.Name); err != nil {
		return err
	}
	if err := r.requireRemote(ctx, in.Name); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()

	args := []string{"fetch"}
	if !in.NoPrune {
		args = append(args, "--prune")
	}
	args = append(args, "--", in.Name)
	cmd := r.engine.cmd(ClassNetwork, "fetch", args...)
	cmd.timeout = r.engine.opts.FetchTimeout
	if err := r.runNetworkStream(ctx, cmd, progress); err != nil {
		return classifyNetworkFailure(err, "fetch")
	}
	return nil
}

// FetchTrackingRef fetches one remote branch into its tracking ref.
func (r *Repository) FetchTrackingRef(ctx context.Context, in TrackingFetchInput) error {
	if err := validateRemoteName(in.Remote); err != nil {
		return err
	}
	if err := validateBranchNameInput(in.Branch); err != nil {
		return err
	}
	if err := r.requireRemote(ctx, in.Remote); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()

	refspec := "+refs/heads/" + in.Branch + ":refs/remotes/" + in.Remote + "/" + in.Branch
	cmd := r.engine.cmd(ClassNetwork, "fetch tracking",
		"fetch", "--no-tags", "--", in.Remote, refspec)
	cmd.timeout = 60 * time.Second
	if err := r.runNetworkStream(ctx, cmd, nil); err != nil {
		return classifyNetworkFailure(err, "fetch")
	}
	return nil
}

// runNetworkStream runs a streaming network command from the repository root.
func (r *Repository) runNetworkStream(ctx context.Context, cmd command, progress ProgressFunc) error {
	assembler := newProgressAssembler(progress)
	_, err := r.engine.runStream(ctx, r.root, cmd, execx.StreamHandlers{
		Stderr: assembler.Write,
	})
	return err
}

// Pull pulls the current branch's upstream.
func (w *Worktree) Pull(ctx context.Context, opts PullOptions) (UpstreamResult, error) {
	branch, upstream, err := w.syncPreconditions(ctx)
	if err != nil {
		return UpstreamResult{}, err
	}
	if err := w.checkRemoteExists(ctx, upstream); err != nil {
		return UpstreamResult{}, err
	}
	args := []string{"pull"}
	if opts.Rebase {
		args = append(args, "--rebase")
	} else {
		args = append(args, "--ff-only")
	}
	cmd := w.engine.cmd(ClassNetwork, "pull", args...)
	cmd.timeout = w.engine.opts.NetworkTimeout
	assembler := newProgressAssembler(nil)
	if _, runErr := w.engine.runStream(ctx, w.dir, cmd, execx.StreamHandlers{Stderr: assembler.Write}); runErr != nil {
		return UpstreamResult{}, classifyNetworkFailure(runErr, "pull")
	}
	return UpstreamResult{Branch: branch, Upstream: upstream}, nil
}

// Push pushes the current branch to its upstream.
func (w *Worktree) Push(ctx context.Context, _ PushOptions) (UpstreamResult, error) {
	branch, upstream, err := w.syncPreconditions(ctx)
	if err != nil {
		return UpstreamResult{}, err
	}
	if err := w.checkRemoteExists(ctx, upstream); err != nil {
		return UpstreamResult{}, err
	}
	cmd := w.engine.cmd(ClassNetwork, "push", "push")
	cmd.timeout = w.engine.opts.NetworkTimeout
	assembler := newProgressAssembler(nil)
	if _, runErr := w.engine.runStream(ctx, w.dir, cmd, execx.StreamHandlers{Stderr: assembler.Write}); runErr != nil {
		return UpstreamResult{}, classifyNetworkFailure(runErr, "push")
	}
	return UpstreamResult{Branch: branch, Upstream: upstream}, nil
}

// Publish pushes a branch and sets its upstream (origin preferred).
func (w *Worktree) Publish(ctx context.Context, _ PublishOptions) (UpstreamResult, error) {
	head, err := w.Head(ctx)
	if err != nil {
		return UpstreamResult{}, err
	}
	if head.Detached || head.Unborn || head.Branch == "" {
		return UpstreamResult{}, fmt.Errorf("%w: cannot publish a detached or unborn checkout", ErrInvalidArgument)
	}
	remotes, err := w.repo.remoteNames(ctx)
	if err != nil {
		return UpstreamResult{}, err
	}
	if len(remotes) == 0 {
		return UpstreamResult{}, ErrNoRemote
	}
	remote := remotes[0]
	for _, name := range remotes {
		if name == "origin" {
			remote = "origin"
			break
		}
	}
	cmd := w.engine.cmd(ClassNetwork, "publish", "push", "-u", remote, head.Branch)
	cmd.timeout = w.engine.opts.NetworkTimeout
	assembler := newProgressAssembler(nil)
	if _, runErr := w.engine.runStream(ctx, w.dir, cmd, execx.StreamHandlers{Stderr: assembler.Write}); runErr != nil {
		return UpstreamResult{}, classifyNetworkFailure(runErr, "push")
	}
	return UpstreamResult{Branch: head.Branch, Upstream: remote + "/" + head.Branch, Remote: remote, RemoteBranch: head.Branch}, nil
}

// PushTo pushes a local branch to a chosen remote branch.
func (w *Worktree) PushTo(ctx context.Context, in PushToInput) (UpstreamResult, error) {
	if err := w.repo.CheckRefFormat(ctx, in.RemoteBranch, false); err != nil {
		return UpstreamResult{}, err
	}
	if err := validateRemoteName(in.Remote); err != nil {
		return UpstreamResult{}, err
	}
	if err := w.repo.requireRemote(ctx, in.Remote); err != nil {
		return UpstreamResult{}, err
	}
	local := in.LocalBranch
	if local == "" {
		head, err := w.Head(ctx)
		if err != nil {
			return UpstreamResult{}, err
		}
		local = head.Branch
	}
	if local == "" {
		return UpstreamResult{}, fmt.Errorf("%w: cannot push a detached checkout", ErrInvalidArgument)
	}
	cmd := w.engine.cmd(ClassNetwork, "push-to",
		"push", "--set-upstream", in.Remote, local+":"+in.RemoteBranch)
	cmd.timeout = w.engine.opts.NetworkTimeout
	assembler := newProgressAssembler(nil)
	if _, runErr := w.engine.runStream(ctx, w.dir, cmd, execx.StreamHandlers{Stderr: assembler.Write}); runErr != nil {
		return UpstreamResult{}, classifyNetworkFailure(runErr, "push")
	}
	return UpstreamResult{
		Branch:       local,
		Upstream:     in.Remote + "/" + in.RemoteBranch,
		Remote:       in.Remote,
		RemoteBranch: in.RemoteBranch,
	}, nil
}

func (w *Worktree) syncPreconditions(ctx context.Context) (branch, upstream string, err error) {
	head, err := w.Head(ctx)
	if err != nil {
		return "", "", err
	}
	if head.Detached {
		return "", "", fmt.Errorf("%w: cannot sync a detached checkout", ErrInvalidArgument)
	}
	if head.Branch == "" {
		return "", "", fmt.Errorf("%w: no branch to sync", ErrInvalidArgument)
	}
	upstream, err = w.Upstream(ctx)
	if err != nil {
		return "", "", err
	}
	return head.Branch, upstream, nil
}

func (w *Worktree) checkRemoteExists(ctx context.Context, upstream string) error {
	names, err := w.repo.remoteNames(ctx)
	if err != nil {
		return err
	}
	if len(names) == 0 {
		return ErrNoRemote
	}
	remote := upstream
	if slash := strings.IndexByte(upstream, '/'); slash > 0 {
		remote = upstream[:slash]
	}
	for _, name := range names {
		if name == remote {
			return nil
		}
	}
	return fmt.Errorf("%w: %s", ErrNoRemote, remote)
}
