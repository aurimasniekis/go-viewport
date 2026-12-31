package library

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// CredentialInput creates or changes a credential.
type CredentialInput struct {
	Name     string `json:"name" minLength:"1" maxLength:"100"`
	Kind     string `json:"kind" enum:"password,external" doc:"password: ViewPort keeps it, encrypted. external: ViewPort reads it from a file on the server at every connection."`
	Username string `json:"username" required:"false" maxLength:"255"`
	Domain   string `json:"domain" required:"false" maxLength:"255"`
	// Password is only ever taken in.
	Password  string   `json:"password,omitempty" writeOnly:"true" maxLength:"1024" doc:"Never returned; has_password says one is stored. Leave it out to keep it."`
	Reference string   `json:"reference" required:"false" maxLength:"255" doc:"Name of the file in the secrets directory, for the external kind"`
	Hosts     []string `json:"hosts" required:"false" maxItems:"200" doc:"Hosts it may be used for, as names, patterns or networks. A shared credential goes only to these, unless somebody with credentials:manage attached it."`
}

// Credential is a user name with a password that nobody gets back.
type Credential struct {
	ID string `json:"id"`
	CredentialInput
	Shared      bool      `json:"shared"`
	HasPassword bool      `json:"has_password"`
	Connections int       `json:"connections" doc:"How many connections use it"`
	LastUsedAt  time.Time `json:"last_used_at,omitzero"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	Version     int64     `json:"version"`
	humakit.ETagField

	owner string
}

// VersionOf is the source of the entity tag.
func (c Credential) VersionOf() any { return c.Version }

//nolint:gosec // the names of columns
const credentialQuery = `SELECT id, name, kind, username, domain, reference, hosts, owner_id, sealed IS NOT NULL, last_used_at, created_at, updated_at, version,
	(SELECT count(*) FROM connections c WHERE c.credential_id = credentials.id) FROM credentials`

func scanCredential(row scanner) (c Credential, err error) {
	var hosts string
	var used, created, updated int64
	if err = row(&c.ID, &c.Name, &c.Kind, &c.Username, &c.Domain, &c.Reference, &hosts, &c.owner, &c.HasPassword, &used, &created, &updated, &c.Version, &c.Connections); err != nil {
		return c, err
	}
	if used > 0 {
		c.LastUsedAt = sqlitedb.FromMillis(used)
	}
	c.Shared, c.CreatedAt, c.UpdatedAt = c.owner == "", sqlitedb.FromMillis(created), sqlitedb.FromMillis(updated)
	c.SetETag(humakit.ETag(c.VersionOf()))
	return c, json.Unmarshal([]byte(hosts), &c.Hosts)
}

func getCredential(ctx context.Context, q querier, id string) (Credential, error) {
	return one("credential", q.QueryRowContext(ctx, credentialQuery+` WHERE id = ?`, id), scanCredential)
}

func (c Caller) seesCredential(cr Credential) bool {
	if cr.owner != "" {
		return cr.owner == c.UserID
	}
	return c.Can(CredentialsUse) || c.Can(CredentialsManage)
}

// Credentials lists those the caller may use. They hold no password.
func (s *Service) Credentials(ctx context.Context) ([]Credential, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return nil, err
	}
	all, err := many(ctx, s.st.Read(), scanCredential, credentialQuery+` ORDER BY name COLLATE NOCASE, id`)
	out := []Credential{}
	for _, cr := range all {
		if c.seesCredential(cr) {
			out = append(out, cr)
		}
	}
	return out, err
}

// Credential returns one of them.
func (s *Service) Credential(ctx context.Context, id string) (Credential, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return Credential{}, err
	}
	cr, err := getCredential(ctx, s.st.Read(), id)
	if err == nil && !c.seesCredential(cr) {
		return Credential{}, apperr.New(apperr.CodeNotFound, "there is no such credential")
	}
	return cr, err
}

var referenceRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

func (s *Service) checkCredential(in *CredentialInput, shared, stored bool) error {
	var v apperr.Validation
	text(&v, "name", &in.Name, 1, 400)
	text(&v, "username", &in.Username, 0, 255)
	text(&v, "domain", &in.Domain, 0, 255)
	v.Check(!strings.ContainsRune(in.Password, 0), "password", "must not hold a zero character")
	hosts := []string{}
	for _, h := range in.Hosts {
		if h = destination.Host(h); h != "" {
			v.Check(!strings.ContainsAny(h, " \t"), "hosts", "%q is not a name, a pattern or a network", h)
			hosts = append(hosts, h)
		}
	}
	in.Hosts = hosts
	switch in.Kind {
	case "password":
		v.Check(in.Reference == "", "reference", "is only for the external kind")
		v.Check(in.Password != "" || stored, "password", "is missing")
	case "external":
		// Whoever names a file can have it sent to a machine.
		v.Check(shared, "kind", "only shared credentials can refer to a file")
		v.Check(s.secretsDir != "", "kind", "rdp.secrets_dir is not configured on the server")
		v.Check(referenceRE.MatchString(in.Reference), "reference", "must be a file name of letters, digits, dots, dashes and underscores")
		v.Check(in.Password == "", "password", "is not stored for the external kind")
	default:
		v.Add("kind", "must be password or external")
	}
	return v.Err()
}

func credentialContext(id string) []byte { return []byte("credential:" + id) }

func (s *Service) recordCredential(ctx context.Context, tx *sqlitedb.Tx, action string, c Credential, passwordChanged bool) error {
	return s.st.Record(ctx, tx, store.Change{Kind: "credential", Action: action, ID: c.ID, Name: c.Name, Version: c.Version,
		Details: map[string]any{"shared": c.Shared, "kind": c.Kind, "hosts": c.Hosts, "password_changed": passwordChanged}})
}

// CreateCredential stores a credential, shared or the caller's own.
func (s *Service) CreateCredential(ctx context.Context, in CredentialInput, shared bool) (cr Credential, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return cr, err
	}
	owner := c.UserID
	if shared {
		owner = ""
	}
	if err := c.edits(owner, CredentialsManage, CredentialsOwn); err != nil {
		return cr, err
	}
	if err := s.checkCredential(&in, shared, false); err != nil {
		return cr, err
	}
	id, err := ulid.NewPrefixed("crd")
	if err != nil {
		return cr, err
	}
	var sealed []byte
	if in.Password != "" {
		if sealed, err = s.st.Keys.Seal(store.KeySecret, credentialContext(id), []byte(in.Password)); err != nil {
			return cr, err
		}
	}
	err = s.st.Tx(ctx, "credential.create", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO credentials (id, name, owner_id, kind, username, domain, sealed, reference, hosts, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, in.Name, owner, in.Kind, in.Username, in.Domain, sealed, in.Reference, encode(in.Hosts), tx.NowMillis(), tx.NowMillis()); err != nil {
			return taken(err, "credential", in.Name)
		}
		if cr, err = getCredential(ctx, tx, id); err != nil {
			return err
		}
		return s.recordCredential(ctx, tx, "create", cr, in.Password != "")
	})
	return cr, err
}

// UpdateCredential replaces a credential. Without a password the stored one stays.
func (s *Service) UpdateCredential(ctx context.Context, id string, in CredentialInput, check func(Credential) error) (cr Credential, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return cr, err
	}
	err = s.st.Tx(ctx, "credential.update", func(tx *sqlitedb.Tx) error {
		cur, err := getCredential(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := c.edits(cur.owner, CredentialsManage, CredentialsOwn); err != nil {
			return err
		}
		if check != nil {
			if err := check(cur); err != nil {
				return err
			}
		}
		if err := s.checkCredential(&in, cur.Shared, cur.HasPassword); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE credentials SET name = ?, kind = ?, username = ?, domain = ?, reference = ?, hosts = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
			in.Name, in.Kind, in.Username, in.Domain, in.Reference, encode(in.Hosts), tx.NowMillis(), id); err != nil {
			return taken(err, "credential", in.Name)
		}
		if in.Password != "" || in.Kind == "external" {
			var sealed []byte
			if in.Password != "" {
				if sealed, err = s.st.Keys.Seal(store.KeySecret, credentialContext(id), []byte(in.Password)); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, `UPDATE credentials SET sealed = ? WHERE id = ?`, sealed, id); err != nil {
				return err
			}
		}
		if cr, err = getCredential(ctx, tx, id); err != nil {
			return err
		}
		return s.recordCredential(ctx, tx, "update", cr, in.Password != "")
	})
	return cr, err
}

// DeleteCredential removes a credential no connection uses.
func (s *Service) DeleteCredential(ctx context.Context, id string) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.st.Tx(ctx, "credential.delete", func(tx *sqlitedb.Tx) error {
		cr, err := getCredential(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := c.edits(cr.owner, CredentialsManage, CredentialsOwn); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM credentials WHERE id = ?`, id); err != nil {
			return inUse(err, "credential")
		}
		return s.recordCredential(ctx, tx, "delete", cr, false)
	})
}

// open returns the password. Only a session that starts calls it.
func (s *Service) open(ctx context.Context, cr Credential) (string, error) {
	if cr.Kind == "external" {
		if s.secretsDir == "" || !referenceRE.MatchString(cr.Reference) {
			return "", apperr.New(apperr.CodeConflict, "the credential %q refers to a file, and rdp.secrets_dir is not configured", cr.Name)
		}
		root, err := os.OpenRoot(s.secretsDir)
		if err != nil {
			return "", apperr.New(apperr.CodeConflict, "the secrets directory cannot be read")
		}
		defer func() { _ = root.Close() }()
		b, err := root.ReadFile(filepath.Base(cr.Reference))
		if err != nil || len(b) > 4096 {
			return "", apperr.New(apperr.CodeConflict, "the file of the credential %q cannot be read", cr.Name)
		}
		return strings.TrimRight(string(b), "\r\n"), nil
	}
	var sealed []byte
	if err := s.st.Read().QueryRowContext(ctx, `SELECT sealed FROM credentials WHERE id = ?`, cr.ID).Scan(&sealed); err != nil {
		return "", err
	}
	plain, err := s.st.Keys.Open(store.KeySecret, credentialContext(cr.ID), sealed)
	return string(plain), err
}
