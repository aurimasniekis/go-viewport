package library

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// Certificate is one a server showed, or that somebody entered ahead.
type Certificate struct {
	ID        string    `json:"id"`
	Host      string    `json:"host"`
	Port      int       `json:"port"`
	SHA256    string    `json:"sha256" doc:"Fingerprint of the certificate"`
	Subject   string    `json:"subject"`
	Issuer    string    `json:"issuer"`
	NotBefore time.Time `json:"not_before,omitzero"`
	NotAfter  time.Time `json:"not_after,omitzero"`
	Trusted   bool      `json:"trusted"`
	TrustedBy string    `json:"trusted_by"`
	TrustedAt time.Time `json:"trusted_at,omitzero"`
	SeenAt    time.Time `json:"seen_at"`
	Version   int64     `json:"version"`
	humakit.ETagField
}

// VersionOf is the source of the entity tag.
func (c Certificate) VersionOf() any { return c.Version }

const certificateQuery = `SELECT id, host, port, sha256, subject, issuer, not_before, not_after, trusted, trusted_by, trusted_at, seen_at, version FROM certificates`

func scanCertificate(row scanner) (c Certificate, err error) {
	var before, after, trusted, seen int64
	if err = row(&c.ID, &c.Host, &c.Port, &c.SHA256, &c.Subject, &c.Issuer, &before, &after, &c.Trusted, &c.TrustedBy, &trusted, &seen, &c.Version); err != nil {
		return c, err
	}
	for _, p := range []struct {
		to *time.Time
		ms int64
	}{{&c.NotBefore, before}, {&c.NotAfter, after}, {&c.TrustedAt, trusted}, {&c.SeenAt, seen}} {
		if p.ms != 0 {
			*p.to = sqlitedb.FromMillis(p.ms)
		}
	}
	c.SetETag(humakit.ETag(c.VersionOf()))
	return c, nil
}

func getCertificate(ctx context.Context, q querier, id string) (Certificate, error) {
	return one("certificate", q.QueryRowContext(ctx, certificateQuery+` WHERE id = ?`, id), scanCertificate)
}

// Certificates lists every certificate, by host.
func (s *Service) Certificates(ctx context.Context) ([]Certificate, error) {
	return many(ctx, s.st.Read(), scanCertificate, certificateQuery+` ORDER BY host, port, seen_at DESC`)
}

// Certificate returns one.
func (s *Service) Certificate(ctx context.Context, id string) (Certificate, error) {
	return getCertificate(ctx, s.st.Read(), id)
}

// Pins are the fingerprints trusted for an address. Without any of its own,
// those of the machine's other addresses count: whoever holds the same key is
// the same machine.
func (s *Service) Pins(ctx context.Context, host string, port int, others []string) ([]string, error) {
	const query = `SELECT DISTINCT sha256 FROM certificates WHERE host IN (SELECT value FROM json_each(?)) AND port = ? AND trusted = 1`
	scan := func(row scanner) (p string, err error) { return p, row(&p) }
	own, err := many(ctx, s.st.Read(), scan, query, encode([]string{destination.Host(host)}), port)
	if err != nil || len(own) > 0 || len(others) == 0 {
		return own, err
	}
	return many(ctx, s.st.Read(), scan, query, encode(others), port)
}

// Seen notes a certificate a server showed, without trusting it. changed says
// that another one is trusted for the same address, or for one of the others
// the machine has.
func (s *Service) Seen(ctx context.Context, host string, port int, others []string, der []byte) (c Certificate, changed bool, err error) {
	sum := sha256.Sum256(der)
	fp := hex.EncodeToString(sum[:])
	var subject, issuer string
	var before, after int64
	if x, err := x509.ParseCertificate(der); err == nil {
		subject, issuer, before, after = clip(x.Subject.String()), clip(x.Issuer.String()), x.NotBefore.UnixMilli(), x.NotAfter.UnixMilli()
	}
	id, err := ulid.NewPrefixed("crt")
	if err != nil {
		return c, false, err
	}
	host = destination.Host(host)
	err = s.st.Tx(ctx, "certificate.seen", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO certificates (id, host, port, sha256, subject, issuer, not_before, not_after, seen_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (host, port, sha256) DO UPDATE SET seen_at = excluded.seen_at,
			subject = excluded.subject, issuer = excluded.issuer, not_before = excluded.not_before, not_after = excluded.not_after`,
			id, host, port, fp, subject, issuer, before, after, tx.NowMillis(), tx.NowMillis()); err != nil {
			return err
		}
		if c, err = one("certificate", tx.QueryRowContext(ctx, certificateQuery+` WHERE host = ? AND port = ? AND sha256 = ?`, host, port, fp), scanCertificate); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM certificates WHERE host IN (SELECT value FROM json_each(?)) AND port = ? AND trusted = 1 AND sha256 <> ?)`,
			encode(append([]string{host}, others...)), port, fp).Scan(&changed); err != nil {
			return err
		}
		if !changed {
			return s.st.Notify(ctx, tx, store.Change{Kind: "certificate", Action: "update", ID: c.ID, Version: c.Version})
		}
		return s.st.Record(ctx, tx, store.Change{Kind: "certificate", Action: "changed", ID: c.ID, Name: c.Host, Version: c.Version,
			Details: map[string]any{"sha256": fp, "port": port}})
	})
	return c, changed, err
}

func clip(s string) string {
	if len(s) > 500 {
		return s[:500]
	}
	return s
}

// Trust trusts a certificate for its address. replace withdraws the trust in
// the others of that address, as after a renewal.
func (s *Service) Trust(ctx context.Context, id string, replace bool) (c Certificate, err error) {
	caller, err := s.caller(ctx)
	if err != nil {
		return c, err
	}
	u, err := s.users.Get(ctx, caller.UserID)
	if err != nil {
		return c, err
	}
	err = s.st.Tx(ctx, "certificate.trust", func(tx *sqlitedb.Tx) error {
		if c, err = getCertificate(ctx, tx, id); err != nil {
			return err
		}
		if replace {
			if _, err := tx.ExecContext(ctx, `UPDATE certificates SET trusted = 0, version = version + 1 WHERE host = ? AND port = ? AND trusted = 1 AND id <> ?`, c.Host, c.Port, id); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE certificates SET trusted = 1, trusted_by = ?, trusted_at = ?, version = version + 1 WHERE id = ?`, u.Username, tx.NowMillis(), id); err != nil {
			return err
		}
		if c, err = getCertificate(ctx, tx, id); err != nil {
			return err
		}
		return s.st.Record(ctx, tx, store.Change{Kind: "certificate", Action: "trust", ID: id, Name: c.Host, Version: c.Version,
			Details: map[string]any{"sha256": c.SHA256, "port": c.Port, "replace": replace}})
	})
	return c, err
}

// AddCertificate trusts a fingerprint before the server was ever connected to.
func (s *Service) AddCertificate(ctx context.Context, host string, port int, fingerprint string) (c Certificate, err error) {
	var v apperr.Validation
	host = destination.Host(host)
	fp, ok := Fingerprint(fingerprint)
	v.Check(destination.CheckHost(host), "host", "must be a name or an address")
	v.Check(port > 0 && port < 65536, "port", "must be 1 to 65535")
	v.Check(ok, "sha256", "must be a SHA-256 fingerprint of 64 hexadecimal digits")
	if err := v.Err(); err != nil {
		return c, err
	}
	id, err := ulid.NewPrefixed("crt")
	if err != nil {
		return c, err
	}
	err = s.st.Tx(ctx, "certificate.add", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO certificates (id, host, port, sha256, seen_at, created_at) VALUES (?, ?, ?, ?, 0, ?)
			ON CONFLICT (host, port, sha256) DO NOTHING`, id, host, port, fp, tx.NowMillis()); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT id FROM certificates WHERE host = ? AND port = ? AND sha256 = ?`, host, port, fp).Scan(&id)
	})
	if err != nil {
		return c, err
	}
	return s.Trust(ctx, id, false)
}

// Fingerprint brings a SHA-256 fingerprint to its stored form.
func Fingerprint(s string) (string, bool) {
	out := make([]byte, 0, 64)
	for i := range len(s) {
		switch c := s[i]; {
		case c == ':' || c == ' ':
		case c >= '0' && c <= '9' || c >= 'a' && c <= 'f':
			out = append(out, c)
		case c >= 'A' && c <= 'F':
			out = append(out, c+'a'-'A')
		default:
			return "", false
		}
	}
	return string(out), len(out) == 64
}

// ForgetCertificate removes a certificate and with it the trust.
func (s *Service) ForgetCertificate(ctx context.Context, id string) error {
	return s.st.Tx(ctx, "certificate.delete", func(tx *sqlitedb.Tx) error {
		c, err := getCertificate(ctx, tx, id)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM certificates WHERE id = ?`, id); err != nil {
			return err
		}
		return s.st.Record(ctx, tx, store.Change{Kind: "certificate", Action: "delete", ID: id, Name: c.Host, Version: c.Version,
			Details: map[string]any{"sha256": c.SHA256, "port": c.Port, "trusted": c.Trusted}})
	})
}
