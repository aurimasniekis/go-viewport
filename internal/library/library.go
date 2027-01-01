// Package library holds what people connect to: connections in folders, the
// profiles they share, credentials, favorites and trusted certificates.
package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/auth/rbac"
	"github.com/aurimasniekis/go-x/auth/webapi"
	"github.com/aurimasniekis/go-x/sqlitedb"

	"github.com/aurimasniekis/go-viewport/internal/appicon"
	"github.com/aurimasniekis/go-viewport/internal/identity"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// Permissions of the library.
//
//nolint:gochecknoglobals // read-only definitions
var (
	Read              = rbac.Permission{Object: "connections", Action: "read"}
	Connect           = rbac.Permission{Object: "connections", Action: "connect"}
	Quick             = rbac.Permission{Object: "connections", Action: "quick"}
	Personal          = rbac.Permission{Object: "connections", Action: "personal"}
	Write             = rbac.Permission{Object: "connections", Action: "write"}
	All               = rbac.Permission{Object: "connections", Action: "all"}
	FoldersManage     = rbac.Permission{Object: "folders", Action: "manage"}
	ProfilesManage    = rbac.Permission{Object: "profiles", Action: "manage"}
	CredentialsUse    = rbac.Permission{Object: "credentials", Action: "use"}
	CredentialsOwn    = rbac.Permission{Object: "credentials", Action: "personal"}
	CredentialsManage = rbac.Permission{Object: "credentials", Action: "manage"}
	CertificatesTrust = rbac.Permission{Object: "certificates", Action: "trust"}
)

// Service manages the library.
type Service struct {
	st         *store.Store
	users      *identity.Users
	secretsDir string

	// Fields so that tests of the icon limit can replace them.
	iconClock func() time.Time
	drawIcon  func(colour, initials string, size appicon.Size) ([]byte, error)
}

// New returns the service. secretsDir holds the files external credentials
// refer to; "" turns them off.
func New(st *store.Store, users *identity.Users, secretsDir string) *Service {
	return &Service{st: st, users: users, secretsDir: secretsDir, iconClock: time.Now, drawIcon: appicon.Draw}
}

// Caller is who asks, as far as the library cares.
type Caller struct {
	UserID string
	Roles  []string
	Can    func(rbac.Permission) bool
}

type asKey struct{}

// As returns a context in which the library acts for a user without a
// request, with what that user may do at that moment.
func As(ctx context.Context, userID string) context.Context {
	return context.WithValue(ctx, asKey{}, userID)
}

// caller reads who asks from ctx. Without anybody nothing is allowed.
func (s *Service) caller(ctx context.Context) (Caller, error) {
	var c Caller
	if id, ok := ctx.Value(asKey{}).(string); ok {
		c = Caller{UserID: id, Can: func(p rbac.Permission) bool { return s.users.Can(id, p) }}
	} else if p, ok := webapi.PrincipalFrom(ctx); ok {
		c = Caller{UserID: p.UserID, Can: p.Can}
	} else {
		return c, apperr.New(apperr.CodeUnauthenticated, "sign in first")
	}
	// A token carries no roles, but its owner has them.
	u, err := s.users.Get(ctx, c.UserID)
	if err != nil {
		return c, err
	}
	if u.Disabled {
		return c, apperr.New(apperr.CodeForbidden, "the account is disabled")
	}
	for _, r := range u.Roles {
		c.Roles = append(c.Roles, string(r))
	}
	return c, nil
}

func (c Caller) need(p rbac.Permission) error {
	if !c.Can(p) {
		return apperr.New(apperr.CodeForbidden, "this needs the permission %s", p)
	}
	return nil
}

// named reports whether an access list lets the caller in.
func (c Caller) named(access []string) bool {
	return slices.ContainsFunc(access, func(a string) bool {
		role, isRole := strings.CutPrefix(a, "role:")
		return a == "user:"+c.UserID || isRole && slices.ContainsFunc(c.Roles, func(r string) bool { return identity.Includes(rbac.Role(r), rbac.Role(role)) })
	})
}

// sees says whether the caller sees something with this owner and access list,
// which is the list of the nearest folder when it has none of its own.
func (c Caller) sees(owner string, access []string) bool {
	if owner != "" {
		return owner == c.UserID
	}
	return len(access) == 0 || c.Can(All) || c.named(access)
}

// keeps refuses an access list that hides something from whoever writes it:
// they could not undo it, and Terraform would make it again at every run.
func (c Caller) keeps(owner string, access []string) error {
	var v apperr.Validation
	v.Check(c.sees(owner, access), "access", "you would not see it yourself; add your role or yourself, or ask somebody with the permission %s", All)
	return v.Err()
}

// edits returns why the caller may not change something with this owner.
func (c Caller) edits(owner string, shared, own rbac.Permission) error {
	if owner == "" {
		return c.need(shared)
	}
	if owner != c.UserID {
		return apperr.New(apperr.CodeNotFound, "there is no such entry")
	}
	return c.need(own)
}

func checkAccess(v *apperr.Validation, access []string) []string {
	access = slices.Clone(access)
	slices.Sort(access)
	if access = slices.Compact(access); access == nil {
		access = []string{}
	}
	for _, a := range access {
		kind, id, _ := strings.Cut(a, ":")
		v.Check(id != "" && (kind == "user" || kind == "role" && identity.ValidRole(rbac.Role(id))), "access", "%q must be role:<role> or user:<id>", a)
	}
	return access
}

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type scanner func(...any) error

// one reads a single row and turns its absence into a not-found error.
func one[T any](what string, row *sql.Row, scan func(scanner) (T, error)) (T, error) {
	v, err := scan(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return v, apperr.New(apperr.CodeNotFound, "there is no such %s", what)
	}
	return v, err
}

func many[T any](ctx context.Context, q querier, scan func(scanner) (T, error), query string, args ...any) ([]T, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	return store.Collect(rows, err, func(r *sql.Rows) (T, error) { return scan(r.Scan) })
}

func encode(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // lists of strings only
	}
	return string(b)
}

func optional(id string) any {
	if id == "" {
		return nil
	}
	return id
}

// text trims a field and checks its length.
func text(v *apperr.Validation, field string, s *string, least, most int) {
	*s = strings.TrimSpace(*s)
	v.Check(len(*s) >= least && len(*s) <= most && !strings.ContainsRune(*s, 0), field, "must have %d to %d characters", least, most)
}

func taken(err error, what, name string) error {
	if sqlitedb.IsConstraint(err) {
		return apperr.New(apperr.CodeAlreadyExists, "there is already a %s named %q here", what, name)
	}
	return err
}

func inUse(err error, what string) error {
	if sqlitedb.IsConstraint(err) {
		return apperr.New(apperr.CodeConflict, "this %s is still in use", what)
	}
	return err
}

// UserOptions returns what the caller prefers for every connection.
func (s *Service) UserOptions(ctx context.Context) (options.Options, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return options.Options{}, err
	}
	return s.userOptions(ctx, c.UserID)
}

func (s *Service) userOptions(ctx context.Context, userID string) (o options.Options, err error) {
	var raw string
	err = s.st.Read().QueryRowContext(ctx, `SELECT options FROM user_options WHERE user_id = ?`, userID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return o, nil
	}
	if err != nil {
		return o, err
	}
	return o, json.Unmarshal([]byte(raw), &o)
}

// SetUserOptions replaces them.
func (s *Service) SetUserOptions(ctx context.Context, o options.Options) (options.Options, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return o, err
	}
	var v apperr.Validation
	o.Check(&v, "")
	for _, n := range o.Names() {
		v.Check(slices.Contains(options.Personal, n), n, "belongs to the connection and cannot be a preference")
	}
	if err := v.Err(); err != nil {
		return o, err
	}
	return o, s.st.Tx(ctx, "user_options.put", func(tx *sqlitedb.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO user_options (user_id, options, updated_at) VALUES (?, ?, ?)
			ON CONFLICT (user_id) DO UPDATE SET options = excluded.options, updated_at = excluded.updated_at`, c.UserID, o.Stored(), tx.NowMillis())
		return err
	})
}
