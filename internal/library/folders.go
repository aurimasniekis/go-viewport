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

const maxDepth = 10

// FolderInput creates or changes a folder.
type FolderInput struct {
	Name     string          `json:"name" minLength:"1" maxLength:"100"`
	ParentID string          `json:"parent_id" required:"false" doc:"Folder this one is in; empty: the top"`
	Access   []string        `json:"access" required:"false" maxItems:"100" doc:"Who sees a shared folder, as role:<role> or user:<id>. Empty: as its parent, and at the top everyone."`
	Options  options.Options `json:"options" required:"false" doc:"Options its connections inherit"`
}

// Folder groups connections, which inherit its options and access.
type Folder struct {
	ID string `json:"id"`
	FolderInput
	Shared    bool      `json:"shared" doc:"Belongs to everyone and not to one person"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	Version   int64     `json:"version"`
	humakit.ETagField

	owner string
}

// VersionOf is the source of the entity tag.
func (f Folder) VersionOf() any { return f.Version }

const folderColumns = `id, name, coalesce(parent_id, ''), access, options, owner_id, created_at, updated_at, version`

func scanFolder(row scanner) (f Folder, err error) {
	var access, opts string
	var created, updated int64
	if err = row(&f.ID, &f.Name, &f.ParentID, &access, &opts, &f.owner, &created, &updated, &f.Version); err != nil {
		return f, err
	}
	f.Shared, f.CreatedAt, f.UpdatedAt = f.owner == "", sqlitedb.FromMillis(created), sqlitedb.FromMillis(updated)
	f.SetETag(humakit.ETag(f.VersionOf()))
	if err = json.Unmarshal([]byte(access), &f.Access); err == nil {
		err = json.Unmarshal([]byte(opts), &f.Options)
	}
	return f, err
}

func getFolder(ctx context.Context, q querier, id string) (Folder, error) {
	return one("folder", q.QueryRowContext(ctx, `SELECT `+folderColumns+` FROM folders WHERE id = ?`, id), scanFolder)
}

// tree is every folder by its ID.
type tree map[string]Folder

func loadTree(ctx context.Context, q querier) (tree, error) {
	list, err := many(ctx, q, scanFolder, `SELECT `+folderColumns+` FROM folders`)
	t := tree{}
	for _, f := range list {
		t[f.ID] = f
	}
	return t, err
}

// chain is the folder and those it is in, the top one first.
func (t tree) chain(id string) []Folder {
	var out []Folder
	for range maxDepth + 1 {
		f, ok := t[id]
		if !ok {
			break
		}
		out = append([]Folder{f}, out...)
		id = f.ParentID
	}
	return out
}

// access is the list that counts for something in folder id with its own list.
func (t tree) access(own []string, id string) []string {
	if len(own) > 0 {
		return own
	}
	chain := t.chain(id)
	for i := len(chain) - 1; i >= 0; i-- {
		if len(chain[i].Access) > 0 {
			return chain[i].Access
		}
	}
	return nil
}

// Folders lists what the caller sees, by name.
func (s *Service) Folders(ctx context.Context) ([]Folder, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return nil, err
	}
	t, err := loadTree(ctx, s.st.Read())
	if err != nil {
		return nil, err
	}
	all, err := many(ctx, s.st.Read(), scanFolder, `SELECT `+folderColumns+` FROM folders ORDER BY name COLLATE NOCASE, id`)
	out := []Folder{}
	for _, f := range all {
		if c.sees(f.owner, t.access(f.Access, f.ParentID)) {
			out = append(out, f)
		}
	}
	return out, err
}

// Folder returns one folder the caller sees.
func (s *Service) Folder(ctx context.Context, id string) (Folder, error) {
	list, err := s.Folders(ctx)
	if err != nil {
		return Folder{}, err
	}
	for _, f := range list {
		if f.ID == id {
			return f, nil
		}
	}
	return Folder{}, apperr.New(apperr.CodeNotFound, "there is no such folder")
}

func (in *FolderInput) validate(owner string) error {
	var v apperr.Validation
	text(&v, "name", &in.Name, 1, 400)
	in.Access = checkAccess(&v, in.Access)
	v.Check(owner == "" || len(in.Access) == 0, "access", "only a shared folder has an access list")
	in.Options.Check(&v, "options.")
	return v.Err()
}

// place checks that a folder with this owner may be in parent.
func (t tree) place(c Caller, id, parent, owner string) error {
	var v apperr.Validation
	if parent == "" {
		return nil
	}
	p, ok := t[parent]
	v.Check(ok && p.owner == owner && c.sees(owner, t.access(nil, parent)), "parent_id", "there is no such folder")
	chain := t.chain(parent)
	v.Check(len(chain) < maxDepth, "parent_id", "folders may be %d deep", maxDepth)
	for _, f := range chain {
		v.Check(id == "" || f.ID != id, "parent_id", "a folder cannot be inside itself")
	}
	return v.Err()
}

func (s *Service) recordFolder(ctx context.Context, tx *sqlitedb.Tx, action string, f Folder) error {
	return s.st.Record(ctx, tx, store.Change{Kind: "folder", Action: action, ID: f.ID, Name: f.Name, Version: f.Version,
		Details: map[string]any{"shared": f.Shared, "parent_id": f.ParentID, "access": f.Access, "options": f.Options.Names()}})
}

// CreateFolder adds a folder, shared or the caller's own.
func (s *Service) CreateFolder(ctx context.Context, in FolderInput, shared bool) (f Folder, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return f, err
	}
	owner := c.UserID
	if shared {
		owner = ""
	}
	if err := c.edits(owner, FoldersManage, Personal); err != nil {
		return f, err
	}
	if err := in.validate(owner); err != nil {
		return f, err
	}
	id, err := ulid.NewPrefixed("fld")
	if err != nil {
		return f, err
	}
	err = s.st.Tx(ctx, "folder.create", func(tx *sqlitedb.Tx) error {
		t, err := loadTree(ctx, tx)
		if err != nil {
			return err
		}
		if err := t.place(c, "", in.ParentID, owner); err != nil {
			return err
		}
		if err := c.keeps(owner, t.access(in.Access, in.ParentID)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO folders (id, name, parent_id, owner_id, access, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, in.Name, optional(in.ParentID), owner, encode(in.Access), in.Options.Stored(), tx.NowMillis(), tx.NowMillis()); err != nil {
			return taken(err, "folder", in.Name)
		}
		if f, err = getFolder(ctx, tx, id); err != nil {
			return err
		}
		return s.recordFolder(ctx, tx, "create", f)
	})
	return f, err
}

// UpdateFolder replaces a folder.
func (s *Service) UpdateFolder(ctx context.Context, id string, in FolderInput, check func(Folder) error) (f Folder, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return f, err
	}
	err = s.st.Tx(ctx, "folder.update", func(tx *sqlitedb.Tx) error {
		cur, err := getFolder(ctx, tx, id)
		if err != nil {
			return err
		}
		t, err := loadTree(ctx, tx)
		if err != nil {
			return err
		}
		if !c.sees(cur.owner, t.access(cur.Access, cur.ParentID)) {
			return apperr.New(apperr.CodeNotFound, "there is no such folder")
		}
		if err := c.edits(cur.owner, FoldersManage, Personal); err != nil {
			return err
		}
		if check != nil {
			if err := check(cur); err != nil {
				return err
			}
		}
		if err := in.validate(cur.owner); err != nil {
			return err
		}
		if err := t.place(c, id, in.ParentID, cur.owner); err != nil {
			return err
		}
		if err := c.keeps(cur.owner, t.access(in.Access, in.ParentID)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET name = ?, parent_id = ?, access = ?, options = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
			in.Name, optional(in.ParentID), encode(in.Access), in.Options.Stored(), tx.NowMillis(), id); err != nil {
			return taken(err, "folder", in.Name)
		}
		if f, err = getFolder(ctx, tx, id); err != nil {
			return err
		}
		return s.recordFolder(ctx, tx, "update", f)
	})
	return f, err
}

// DeleteFolder removes an empty folder.
func (s *Service) DeleteFolder(ctx context.Context, id string) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.st.Tx(ctx, "folder.delete", func(tx *sqlitedb.Tx) error {
		f, err := getFolder(ctx, tx, id)
		if err != nil {
			return err
		}
		t, err := loadTree(ctx, tx)
		if err != nil {
			return err
		}
		if !c.sees(f.owner, t.access(f.Access, f.ParentID)) {
			return apperr.New(apperr.CodeNotFound, "there is no such folder")
		}
		if err := c.edits(f.owner, FoldersManage, Personal); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE id = ?`, id); err != nil {
			if sqlitedb.IsConstraint(err) {
				return apperr.New(apperr.CodeConflict, "the folder is not empty; move or delete what is in it first")
			}
			return err
		}
		return s.recordFolder(ctx, tx, "delete", f)
	})
}
