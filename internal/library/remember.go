package library

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// MayRemember says whether the caller may have passwords saved.
func (s *Service) MayRemember(ctx context.Context) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return c.edits(c.UserID, CredentialsManage, CredentialsOwn)
}

// remembered finds the caller's own credential for a connection. It counts only
// for the machine it was saved for: somebody else may have changed the address.
// An address added later does not get it; see MayUse.
func (s *Service) remembered(ctx context.Context, q querier, c Caller, x Connection) (cr Credential, ok bool, err error) {
	var id string
	err = q.QueryRowContext(ctx, `SELECT credential_id FROM saved_logins WHERE user_id = ? AND connection_id = ?`, c.UserID, x.ID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return cr, false, nil
	}
	if err != nil {
		return cr, false, err
	}
	cr, err = getCredential(ctx, q, id)
	known := slices.ContainsFunc(x.Hosts(), func(h string) bool { return destination.Match(cr.Hosts, h) })
	return cr, err == nil && cr.owner == c.UserID && known, err
}

// Remembered says whether the caller can connect without typing a password.
// missing are the addresses their saved password does not go to, such as one
// that was added later. A credential of the connection takes its place, and
// then nothing is missing.
func (s *Service) Remembered(ctx context.Context, x Connection) (ok bool, missing []string, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return false, nil, err
	}
	cr, ok, err := s.remembered(ctx, s.st.Read(), c, x)
	if err != nil || cr.ID == "" || cr.owner != c.UserID || x.CredentialID != "" {
		return ok, nil, err
	}
	return ok, slices.DeleteFunc(x.Hosts(), func(h string) bool { return destination.Match(cr.Hosts, h) }), nil
}

// Remember saves what the caller signed in with, as a credential of their own
// that goes to the addresses of this machine only. x is the connection as it
// was when the session began: an address that was removed or added since is
// left out.
func (s *Service) Remember(ctx context.Context, x Connection, l Login) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	if err := c.edits(c.UserID, CredentialsManage, CredentialsOwn); err != nil {
		return err
	}
	if x.ID == "" || l.Password == "" {
		return apperr.New(apperr.CodeInvalid, "there is no password to save")
	}
	return s.st.Tx(ctx, "credential.remember", func(tx *sqlitedb.Tx) error {
		now, err := getConnection(ctx, tx, c.UserID, x.ID)
		if err != nil {
			return err
		}
		hosts := slices.DeleteFunc(x.Hosts(), func(h string) bool { return now.Port != x.Port || !slices.Contains(now.Hosts(), h) })
		if len(hosts) == 0 {
			return apperr.New(apperr.CodeConflict, "the connection now leads to another machine")
		}
		cr, _, err := s.remembered(ctx, tx, c, x)
		if err != nil {
			return err
		}
		action, id := "update", cr.ID
		if id == "" {
			action = "create"
			if id, err = ulid.NewPrefixed("crd"); err != nil {
				return err
			}
		}
		sealed, err := s.st.Keys.Seal(store.KeySecret, credentialContext(id), []byte(l.Password))
		if err != nil {
			return err
		}
		if action == "create" {
			name, err := freeName(ctx, tx, c.UserID, x.Name)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO credentials (id, name, owner_id, kind, username, domain, sealed, hosts, last_used_at, created_at, updated_at)
				VALUES (?, ?, ?, 'password', ?, ?, ?, ?, ?, ?, ?)`, id, name, c.UserID, l.Username, l.Domain, sealed, encode(hosts), tx.NowMillis(), tx.NowMillis(), tx.NowMillis()); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO saved_logins (user_id, connection_id, credential_id) VALUES (?, ?, ?)`, c.UserID, x.ID, id); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `UPDATE credentials SET username = ?, domain = ?, sealed = ?, hosts = ?, last_used_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
			l.Username, l.Domain, sealed, encode(hosts), tx.NowMillis(), tx.NowMillis(), id); err != nil {
			return err
		}
		if cr, err = getCredential(ctx, tx, id); err != nil {
			return err
		}
		return s.recordCredential(ctx, tx, action, cr, true)
	})
}

// freeName is name, with a number when the person has one like it already.
func freeName(ctx context.Context, q querier, owner, name string) (string, error) {
	for n := 1; ; n++ {
		try := name
		if n > 1 {
			try = fmt.Sprintf("%s (%d)", strings.TrimSpace(name), n)
		}
		var used bool
		if err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM credentials WHERE owner_id = ? AND name = ? COLLATE NOCASE)`, owner, try).Scan(&used); err != nil || !used {
			return try, err
		}
	}
}
