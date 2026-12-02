package gitx

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Ref is one branch or remote-tracking ref.
type Ref struct {
	Name     string // short name (refs/heads/ and refs/remotes/ stripped)
	FullName string
	OID      string
	Head     bool // the checkout's current branch, as reported by %(HEAD)
	Local    bool
}

// RefsOptions controls ref listing.
type RefsOptions struct {
	IncludeRemotes bool
}

// Refs lists local branches and optionally remote-tracking refs. Symbolic refs
// (for example refs/remotes/origin/HEAD) are excluded.
func (r *Repository) Refs(ctx context.Context, opts RefsOptions) ([]Ref, error) {
	args := []string{"for-each-ref", "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(symref)", "refs/heads"}
	if opts.IncludeRemotes {
		args = append(args, "refs/remotes")
	}
	out, err := r.engine.runText(ctx, r.root, r.engine.cmd(ClassObserve, "for-each-ref", args...))
	if err != nil {
		return nil, err
	}
	refs := make([]Ref, 0, 32)
	for _, line := range strings.Split(out, "\n") {
		if line == "" {
			continue
		}
		fields := strings.Split(line, "\x00")
		if len(fields) < 4 {
			continue
		}
		fullName, oid, headMark, symref := fields[0], fields[1], fields[2], fields[3]
		if symref != "" {
			continue
		}
		local := strings.HasPrefix(fullName, "refs/heads/")
		name := strings.TrimPrefix(fullName, "refs/heads/")
		if !local {
			name = strings.TrimPrefix(fullName, "refs/remotes/")
		}
		refs = append(refs, Ref{
			Name:     name,
			FullName: fullName,
			OID:      oid,
			Head:     headMark == "*",
			Local:    local,
		})
	}
	sort.SliceStable(refs, func(i, j int) bool {
		if refs[i].Head != refs[j].Head {
			return refs[i].Head
		}
		if refs[i].Local != refs[j].Local {
			return refs[i].Local
		}
		if refs[i].Name != refs[j].Name {
			return refs[i].Name < refs[j].Name
		}
		return refs[i].FullName < refs[j].FullName
	})
	return refs, nil
}

// ResolveCommit resolves a revision to a full commit OID.
func (r *Repository) ResolveCommit(ctx context.Context, rev string) (string, error) {
	if err := validateRev(rev); err != nil {
		return "", err
	}
	res, err := r.engine.run(ctx, r.root, acceptsCodes(
		r.engine.cmd(ClassObserve, "resolve", "rev-parse", "--verify", "--end-of-options", rev+"^{commit}"), 1, 128))
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("%w: %q", ErrNotFound, rev)
	}
	oid := strings.TrimSpace(res.Stdout)
	if oid == "" {
		return "", fmt.Errorf("%w: %q", ErrNotFound, rev)
	}
	return oid, nil
}

// ResolveRef resolves a full ref (refs/...) to a commit OID.
func (r *Repository) ResolveRef(ctx context.Context, ref string) (string, error) {
	if err := validateRef(ref); err != nil {
		return "", err
	}
	res, err := r.engine.run(ctx, r.root, acceptsCodes(
		r.engine.cmd(ClassObserve, "resolve", "rev-parse", "--verify", "--end-of-options", ref+"^{commit}"), 1, 128))
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("%w: %q", ErrRefNotFound, ref)
	}
	oid := strings.TrimSpace(res.Stdout)
	if oid == "" {
		return "", fmt.Errorf("%w: %q", ErrRefNotFound, ref)
	}
	return oid, nil
}

// UpdateRefInput updates a ref, optionally with compare-and-swap semantics.
type UpdateRefInput struct {
	Ref           string // full ref
	NewOID        string
	ExpectedOld   string // empty = unconditional
	ReflogMessage string
}

// UpdateRef updates a ref under the repository queue.
func (r *Repository) UpdateRef(ctx context.Context, in UpdateRefInput) error {
	if err := validateRef(in.Ref); err != nil {
		return err
	}
	if err := validateOID(in.NewOID); err != nil {
		return err
	}
	args := []string{"update-ref"}
	if in.ReflogMessage != "" {
		args = append(args, "-m", in.ReflogMessage)
	}
	args = append(args, in.Ref, in.NewOID)
	if in.ExpectedOld != "" {
		if err := validateOID(in.ExpectedOld); err != nil {
			return err
		}
		args = append(args, in.ExpectedOld)
	}

	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()

	if _, runErr := r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "update-ref", args...)); runErr != nil {
		if in.ExpectedOld != "" {
			if current, ok := r.refValue(ctx, in.Ref); !ok || current != in.ExpectedOld {
				return withSentinel(ErrRefMoved, runErr)
			}
		}
		return runErr
	}
	return nil
}

// CompareAndSwapRef updates ref only when it currently points at oldOID.
func (r *Repository) CompareAndSwapRef(ctx context.Context, ref, newOID, oldOID string) error {
	return r.UpdateRef(ctx, UpdateRefInput{Ref: ref, NewOID: newOID, ExpectedOld: oldOID})
}

// DeleteRef deletes a ref, optionally guarded by an expected old value.
func (r *Repository) DeleteRef(ctx context.Context, ref, expectedOld string) error {
	if err := validateRef(ref); err != nil {
		return err
	}
	args := []string{"update-ref", "-d", ref}
	if expectedOld != "" {
		if err := validateOID(expectedOld); err != nil {
			return err
		}
		args = append(args, expectedOld)
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "delete-ref", args...))
	return err
}

func (r *Repository) refValue(ctx context.Context, ref string) (string, bool) {
	res, err := r.engine.run(ctx, r.root, acceptsCodes(
		r.engine.cmd(ClassObserve, "rev-parse", "rev-parse", "--verify", "--end-of-options", ref), 1, 128))
	if err != nil || res.ExitCode != 0 {
		return "", false
	}
	return strings.TrimSpace(res.Stdout), true
}

// IsAncestor reports whether ancestor is reachable from descendant.
func (r *Repository) IsAncestor(ctx context.Context, ancestor, descendant string) (bool, error) {
	if err := validateRev(ancestor); err != nil {
		return false, err
	}
	if err := validateRev(descendant); err != nil {
		return false, err
	}
	res, err := r.engine.run(ctx, r.root, acceptsCodes(
		r.engine.cmd(ClassObserve, "merge-base", "merge-base", "--is-ancestor", ancestor, descendant), 1))
	if err != nil {
		return false, err
	}
	return res.ExitCode == 0, nil
}

// MergeBase returns the best common ancestor of two revisions.
func (r *Repository) MergeBase(ctx context.Context, a, b string) (string, error) {
	if err := validateRev(a); err != nil {
		return "", err
	}
	if err := validateRev(b); err != nil {
		return "", err
	}
	res, err := r.engine.run(ctx, r.root, acceptsCodes(
		r.engine.cmd(ClassObserve, "merge-base", "merge-base", a, b), 1))
	if err != nil {
		return "", err
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("%w: no merge base", ErrNotFound)
	}
	return strings.TrimSpace(res.Stdout), nil
}

// RevListCount counts commits in a revision range.
func (r *Repository) RevListCount(ctx context.Context, revRange string) (int, error) {
	if revRange == "" || strings.HasPrefix(revRange, "-") || strings.ContainsAny(revRange, "\x00\n\r") {
		return 0, fmt.Errorf("%w: invalid revision range", ErrInvalidArgument)
	}
	out, err := r.engine.runText(ctx, r.root, r.engine.cmd(ClassObserve, "rev-list", "rev-list", "--count", revRange))
	if err != nil {
		return 0, err
	}
	count, parseErr := strconv.Atoi(strings.TrimSpace(out))
	if parseErr != nil {
		return 0, fmt.Errorf("%w: unexpected rev-list count %q", ErrInvalidArgument, out)
	}
	return count, nil
}

// CheckRefFormat validates a ref or branch name with Git.
func (r *Repository) CheckRefFormat(ctx context.Context, name string, allowOneLevel bool) error {
	if err := validateRev(name); err != nil {
		return err
	}
	args := []string{"check-ref-format"}
	if allowOneLevel {
		args = append(args, "--allow-onelevel")
	} else {
		args = append(args, "--branch")
	}
	args = append(args, name)
	res, err := r.engine.run(ctx, r.root, acceptsCodes(r.engine.cmd(ClassObserve, "check-ref-format", args...), 1, 128))
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return fmt.Errorf("%w: Git rejected the name %q", ErrInvalidArgument, name)
	}
	return nil
}

// CreateBranch creates a branch at oid without checking it out.
func (r *Repository) CreateBranch(ctx context.Context, name, oid string) error {
	if err := validateBranchNameInput(name); err != nil {
		return err
	}
	if err := validateOID(oid); err != nil {
		return err
	}
	return r.CreateRef(ctx, "refs/heads/"+name, oid)
}

// CreateRef creates a ref directly.
func (r *Repository) CreateRef(ctx context.Context, ref, oid string) error {
	if err := validateRef(ref); err != nil {
		return err
	}
	if err := validateOID(oid); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root,
		r.engine.cmd(ClassRef, "create-ref", "update-ref", ref, oid))
	return err
}

// DeleteBranch deletes a branch; force maps to `branch -D`.
func (r *Repository) DeleteBranch(ctx context.Context, name string, force bool) error {
	if err := validateBranchNameInput(name); err != nil {
		return err
	}
	flag := "-d"
	if force {
		flag = "-D"
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	if _, runErr := r.engine.run(ctx, r.root, r.engine.cmd(ClassRef, "branch delete", "branch", flag, name)); runErr != nil {
		return withSentinel(ErrBranchUnmerged, runErr)
	}
	return nil
}

// SetUpstream sets a branch's upstream to a remote-tracking ref.
func (r *Repository) SetUpstream(ctx context.Context, branch, remoteRef string) error {
	if err := validateBranchNameInput(branch); err != nil {
		return err
	}
	if !strings.HasPrefix(remoteRef, "refs/remotes/") {
		return fmt.Errorf("%w: upstream must be a refs/remotes ref", ErrInvalidArgument)
	}
	if err := validateRef(remoteRef); err != nil {
		return err
	}
	release, err := r.queue.acquire(ctx, "repo:"+r.commonDir)
	if err != nil {
		return err
	}
	defer release()
	_, err = r.engine.run(ctx, r.root,
		r.engine.cmd(ClassRef, "set-upstream", "branch", "--set-upstream-to="+remoteRef, branch))
	return err
}

// CheckAuthorIdentity verifies Git can produce an author identity.
func (r *Repository) CheckAuthorIdentity(ctx context.Context) error {
	res, err := r.engine.run(ctx, r.root, r.engine.cmd(ClassObserve, "var", "var", "GIT_AUTHOR_IDENT"))
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return withSentinel(ErrIdentityMissing, fmt.Errorf("git var GIT_AUTHOR_IDENT exited %d", res.ExitCode))
	}
	return nil
}
