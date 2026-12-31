package library

import (
	"context"
	"encoding/json"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// ProfileInput creates or changes a profile.
type ProfileInput struct {
	Name        string          `json:"name" minLength:"1" maxLength:"100" doc:"Unique, whatever the case"`
	Description string          `json:"description" required:"false" maxLength:"2000"`
	Options     options.Options `json:"options" required:"false"`
}

// Profile is a named set of options connections share.
type Profile struct {
	ID string `json:"id"`
	ProfileInput
	Connections int       `json:"connections" doc:"How many connections use it"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	Version     int64     `json:"version"`
	humakit.ETagField
}

// VersionOf is the source of the entity tag.
func (p Profile) VersionOf() any { return p.Version }

const profileQuery = `SELECT id, name, description, options, created_at, updated_at, version,
	(SELECT count(*) FROM connections c WHERE c.profile_id = profiles.id) FROM profiles`

func scanProfile(row scanner) (p Profile, err error) {
	var opts string
	var created, updated int64
	if err = row(&p.ID, &p.Name, &p.Description, &opts, &created, &updated, &p.Version, &p.Connections); err != nil {
		return p, err
	}
	p.CreatedAt, p.UpdatedAt = sqlitedb.FromMillis(created), sqlitedb.FromMillis(updated)
	p.SetETag(humakit.ETag(p.VersionOf()))
	return p, json.Unmarshal([]byte(opts), &p.Options)
}

func getProfile(ctx context.Context, q querier, id string) (Profile, error) {
	return one("profile", q.QueryRowContext(ctx, profileQuery+` WHERE id = ?`, id), scanProfile)
}

// Profiles lists every profile by name.
func (s *Service) Profiles(ctx context.Context) ([]Profile, error) {
	return many(ctx, s.st.Read(), scanProfile, profileQuery+` ORDER BY name COLLATE NOCASE`)
}

// Profile returns one profile.
func (s *Service) Profile(ctx context.Context, id string) (Profile, error) {
	return getProfile(ctx, s.st.Read(), id)
}

// SaveProfile creates a profile when id is "" and replaces it otherwise.
func (s *Service) SaveProfile(ctx context.Context, id string, in ProfileInput, check func(Profile) error) (p Profile, err error) {
	var v apperr.Validation
	text(&v, "name", &in.Name, 1, 400)
	text(&v, "description", &in.Description, 0, 8000)
	in.Options.Check(&v, "options.")
	if err := v.Err(); err != nil {
		return p, err
	}
	action := "update"
	if id == "" {
		action = "create"
		if id, err = ulid.NewPrefixed("prf"); err != nil {
			return p, err
		}
	}
	err = s.st.Tx(ctx, "profile."+action, func(tx *sqlitedb.Tx) error {
		if action == "create" {
			_, err = tx.ExecContext(ctx, `INSERT INTO profiles (id, name, description, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
				id, in.Name, in.Description, in.Options.Stored(), tx.NowMillis(), tx.NowMillis())
		} else {
			cur, err := getProfile(ctx, tx, id)
			if err != nil {
				return err
			}
			if check != nil {
				if err := check(cur); err != nil {
					return err
				}
			}
			_, err = tx.ExecContext(ctx, `UPDATE profiles SET name = ?, description = ?, options = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
				in.Name, in.Description, in.Options.Stored(), tx.NowMillis(), id)
			if err != nil {
				return taken(err, "profile", in.Name)
			}
		}
		if err != nil {
			return taken(err, "profile", in.Name)
		}
		if p, err = getProfile(ctx, tx, id); err != nil {
			return err
		}
		return s.st.Record(ctx, tx, store.Change{Kind: "profile", Action: action, ID: id, Name: p.Name, Version: p.Version, Details: map[string]any{"options": p.Options.Names()}})
	})
	return p, err
}

// DeleteProfile removes a profile no connection uses.
func (s *Service) DeleteProfile(ctx context.Context, id string) error {
	return s.st.Tx(ctx, "profile.delete", func(tx *sqlitedb.Tx) error {
		p, err := getProfile(ctx, tx, id)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM profiles WHERE id = ?`, id); err != nil {
			return inUse(err, "profile")
		}
		return s.st.Record(ctx, tx, store.Change{Kind: "profile", Action: "delete", ID: id, Name: p.Name, Version: p.Version})
	})
}
