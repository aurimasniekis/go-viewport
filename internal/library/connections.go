package library

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// ConnectionInput creates or changes a connection.
type ConnectionInput struct {
	Name          string          `json:"name" minLength:"1" maxLength:"100"`
	Description   string          `json:"description" required:"false" maxLength:"2000"`
	Host          string          `json:"host" minLength:"1" maxLength:"253" doc:"Name or address of the machine"`
	Port          int             `json:"port" required:"false" minimum:"1" maximum:"65535" default:"3389"`
	FallbackHosts []string        `json:"fallback_hosts" required:"false" maxItems:"5" doc:"Further names or addresses of the same machine, on the same port. They are tried in this order when host cannot be reached. Leaving it out removes them."`
	FolderID      string          `json:"folder_id" required:"false"`
	ProfileID     string          `json:"profile_id" required:"false" doc:"Profile the connection inherits options from"`
	CredentialID  string          `json:"credential_id" required:"false" doc:"Saved credential to sign in with; empty: ask for the password at every connection"`
	Username      string          `json:"username" required:"false" maxLength:"255" doc:"User name to offer when no credential is saved"`
	Domain        string          `json:"domain" required:"false" maxLength:"255"`
	Tags          []string        `json:"tags" required:"false" maxItems:"20" doc:"Lower-case letters, digits and dashes"`
	Access        []string        `json:"access" required:"false" maxItems:"100" doc:"Who sees a shared connection, as role:<role> or user:<id>. Empty: as its folder."`
	Options       options.Options `json:"options" required:"false"`
	Archived      bool            `json:"archived" required:"false" doc:"Keep it out of the library without deleting it"`
}

// maxFallbackHosts bounds how long an attempt with all of them may take.
const maxFallbackHosts = 5

// Hosts are all addresses of the machine, in the order they are tried.
func (in ConnectionInput) Hosts() []string {
	return append([]string{in.Host}, in.FallbackHosts...)
}

// SameMachine says whether both share an address and the port.
func (in ConnectionInput) SameMachine(to ConnectionInput) bool {
	return in.Port == to.Port && slices.ContainsFunc(in.Hosts(), func(h string) bool { return slices.Contains(to.Hosts(), h) })
}

// Connection is a machine people connect to.
type Connection struct {
	ID string `json:"id"`
	ConnectionInput
	Shared          bool      `json:"shared" doc:"Belongs to everyone who has access and not to one person"`
	Editable        bool      `json:"editable" doc:"You may change it"`
	Favorite        bool      `json:"favorite" doc:"One of your favorites"`
	Position        int       `json:"position" doc:"Place among the favorites you see, from 1; 0: not one of them"`
	LastConnectedAt time.Time `json:"last_connected_at,omitzero" doc:"When you last connected"`
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
	Version         int64     `json:"version"`
	humakit.ETagField

	owner string
}

// VersionOf is the source of the entity tag.
func (c Connection) VersionOf() any { return c.Version }

const connectionQuery = `SELECT c.id, c.name, c.description, c.host, c.port, coalesce(c.folder_id, ''), coalesce(c.profile_id, ''), coalesce(c.credential_id, ''),
	c.username, c.domain, c.fallback_hosts, c.tags, c.access, c.options, c.archived, c.owner_id, c.created_at, c.updated_at, c.version,
	coalesce((SELECT position FROM favorites f WHERE f.connection_id = c.id AND f.user_id = ?1), 0),
	coalesce((SELECT max(connected_at) FROM rdp_sessions r WHERE r.connection_id = c.id AND r.user_id = ?1), 0) FROM connections c`

func scanConnection(row scanner) (c Connection, err error) {
	var fallback, tags, access, opts string
	var created, updated, last int64
	if err = row(&c.ID, &c.Name, &c.Description, &c.Host, &c.Port, &c.FolderID, &c.ProfileID, &c.CredentialID, &c.Username, &c.Domain,
		&fallback, &tags, &access, &opts, &c.Archived, &c.owner, &created, &updated, &c.Version, &c.Position, &last); err != nil {
		return c, err
	}
	c.Shared, c.Favorite = c.owner == "", c.Position > 0
	c.CreatedAt, c.UpdatedAt = sqlitedb.FromMillis(created), sqlitedb.FromMillis(updated)
	if last > 0 {
		c.LastConnectedAt = sqlitedb.FromMillis(last)
	}
	c.SetETag(humakit.ETag(c.VersionOf()))
	for _, d := range []struct {
		raw string
		to  any
	}{{fallback, &c.FallbackHosts}, {tags, &c.Tags}, {access, &c.Access}, {opts, &c.Options}} {
		if err = json.Unmarshal([]byte(d.raw), d.to); err != nil {
			return c, err
		}
	}
	return c, nil
}

func getConnection(ctx context.Context, q querier, userID, id string) (Connection, error) {
	return one("connection", q.QueryRowContext(ctx, connectionQuery+` WHERE c.id = ?2`, userID, id), scanConnection)
}

// Filter selects connections.
type Filter struct {
	// Search is text in the name, description, host, tags or folder.
	Search, Tag, FolderID string
	Favorites, Archived   bool
}

// Connections lists what the caller sees, by name.
func (s *Service) Connections(ctx context.Context, f Filter) ([]Connection, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return nil, err
	}
	t, err := loadTree(ctx, s.st.Read())
	if err != nil {
		return nil, err
	}
	all, err := many(ctx, s.st.Read(), scanConnection, connectionQuery+` ORDER BY c.name COLLATE NOCASE, c.id`, c.UserID)
	out := []Connection{}
	words := strings.Fields(strings.ToLower(f.Search))
	for _, x := range all {
		if !c.sees(x.owner, t.access(x.Access, x.FolderID)) || x.Archived != f.Archived || f.Favorites && !x.Favorite ||
			f.Tag != "" && !slices.Contains(x.Tags, f.Tag) || f.FolderID != "" && x.FolderID != f.FolderID {
			continue
		}
		hay := strings.ToLower(strings.Join([]string{x.Name, x.Description, strings.Join(x.Hosts(), " "), strings.Join(x.Tags, " "), t[x.FolderID].Name}, "\n"))
		if slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(hay, w) }) {
			continue
		}
		x.Editable = c.edits(x.owner, Write, Personal) == nil
		out = append(out, x)
	}
	at := places(c, t, all)
	for i := range out {
		out[i].Position = at[out[i].ID]
	}
	return out, err
}

// places numbers the favorites among list that the caller sees, from 1, in their
// order. The stored numbers have gaps where something is out of sight or was
// deleted, so an answer never holds them: it would tell which of the two it is.
func places(c Caller, t tree, list []Connection) map[string]int {
	var seen []Connection
	for _, x := range list {
		if x.Favorite && c.sees(x.owner, t.access(x.Access, x.FolderID)) {
			seen = append(seen, x)
		}
	}
	slices.SortFunc(seen, func(a, b Connection) int {
		return cmp.Or(cmp.Compare(a.Position, b.Position), cmp.Compare(a.ID, b.ID))
	})
	at := map[string]int{}
	for i, x := range seen {
		at[x.ID] = i + 1
	}
	return at
}

// place puts the number an answer holds into one connection.
func place(ctx context.Context, q querier, c Caller, x *Connection) error {
	if !x.Favorite {
		return nil
	}
	t, err := loadTree(ctx, q)
	if err != nil {
		return err
	}
	list, err := many(ctx, q, scanConnection, connectionQuery+` WHERE c.id IN (SELECT connection_id FROM favorites WHERE user_id = ?1)`, c.UserID)
	if err != nil {
		return err
	}
	x.Position = places(c, t, list)[x.ID]
	return nil
}

// Connection returns one connection the caller sees.
func (s *Service) Connection(ctx context.Context, id string) (Connection, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return Connection{}, err
	}
	x, err := s.visible(ctx, s.st.Read(), c, id)
	if err != nil {
		return x, err
	}
	return x, place(ctx, s.st.Read(), c, &x)
}

func (s *Service) visible(ctx context.Context, q querier, c Caller, id string) (Connection, error) {
	x, err := getConnection(ctx, q, c.UserID, id)
	if err != nil {
		return x, err
	}
	t, err := loadTree(ctx, q)
	if err != nil {
		return x, err
	}
	if !c.sees(x.owner, t.access(x.Access, x.FolderID)) {
		return Connection{}, apperr.New(apperr.CodeNotFound, "there is no such connection")
	}
	x.Editable = c.edits(x.owner, Write, Personal) == nil
	return x, nil
}

var tagRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

func (in *ConnectionInput) validate(owner string) error {
	var v apperr.Validation
	text(&v, "name", &in.Name, 1, 400)
	text(&v, "description", &in.Description, 0, 8000)
	text(&v, "username", &in.Username, 0, 255)
	text(&v, "domain", &in.Domain, 0, 255)
	in.Host = destination.Host(in.Host)
	v.Check(destination.CheckHost(in.Host), "host", "must be a name or an address, without a port")
	in.checkFallbackHosts(&v)
	if in.Port == 0 {
		in.Port = 3389
	}
	v.Check(in.Port > 0 && in.Port < 65536, "port", "must be 1 to 65535")
	in.Tags = slices.Clone(in.Tags)
	slices.Sort(in.Tags)
	if in.Tags = slices.Compact(in.Tags); in.Tags == nil {
		in.Tags = []string{}
	}
	v.Check(len(in.Tags) <= 20, "tags", "must be at most 20")
	for _, t := range in.Tags {
		v.Check(tagRE.MatchString(t), "tags", "%q must be lower-case letters, digits and dashes, at most 32", t)
	}
	in.Access = checkAccess(&v, in.Access)
	v.Check(owner == "" || len(in.Access) == 0, "access", "only a shared connection has an access list")
	in.Options.Check(&v, "options.")
	return v.Err()
}

func (in *ConnectionInput) checkFallbackHosts(v *apperr.Validation) {
	// The same address can be written in several ways.
	plain := func(h string) string {
		if a, err := netip.ParseAddr(h); err == nil {
			return a.Unmap().String()
		}
		return h
	}
	hosts, seen := []string{}, []string{plain(in.Host)}
	for _, h := range in.FallbackHosts {
		h = destination.Host(h)
		v.Check(destination.CheckHost(h), "fallback_hosts", "%q must be a name or an address, without a port", h)
		v.Check(!slices.Contains(seen, plain(h)), "fallback_hosts", "%s is there twice", h)
		hosts, seen = append(hosts, h), append(seen, plain(h))
	}
	v.Check(len(hosts) <= maxFallbackHosts, "fallback_hosts", "must be at most %d", maxFallbackHosts)
	in.FallbackHosts = hosts
}

// references checks that everything the input names exists and may be used. cur
// is the connection as it is, or nil for a new one.
func (s *Service) references(ctx context.Context, tx *sqlitedb.Tx, c Caller, owner string, in ConnectionInput, cur *Connection) error {
	var v apperr.Validation
	if in.FolderID != "" {
		f, err := getFolder(ctx, tx, in.FolderID)
		v.Check(err == nil && f.owner == owner, "folder_id", "there is no such folder")
	}
	t, err := loadTree(ctx, tx)
	if err != nil {
		return err
	}
	if in.FolderID != "" && (cur == nil || cur.FolderID != in.FolderID) {
		v.Check(c.sees(owner, t.access(nil, in.FolderID)), "folder_id", "there is no such folder")
	}
	if err := v.Err(); err != nil {
		return err
	}
	if err := c.keeps(owner, t.access(in.Access, in.FolderID)); err != nil {
		return err
	}
	if in.ProfileID != "" {
		_, err := getProfile(ctx, tx, in.ProfileID)
		v.Check(err == nil, "profile_id", "there is no such profile")
	}
	if in.CredentialID != "" {
		cr, err := getCredential(ctx, tx, in.CredentialID)
		added := in.Hosts() // where the credential does not go yet
		if cur != nil && cur.CredentialID == in.CredentialID && cur.Port == in.Port {
			added = slices.DeleteFunc(added, func(h string) bool { return slices.Contains(cur.Hosts(), h) })
		}
		same := len(added) == 0
		wrong := slices.IndexFunc(added, func(h string) bool { return !destination.Match(cr.Hosts, h) })
		switch {
		case err != nil || !same && !c.seesCredential(cr):
			v.Add("credential_id", "there is no such credential")
		case owner == "" && !cr.Shared:
			v.Add("credential_id", "a shared connection needs a shared credential")
		case cr.Shared && wrong >= 0 && !c.Can(CredentialsManage):
			// Otherwise whoever edits a connection could have the password
			// sent to a machine of their own.
			v.Add("credential_id", "this credential may not be used for %s; somebody who manages credentials has to allow it", added[wrong])
		}
	}
	return v.Err()
}

func (s *Service) recordConnection(ctx context.Context, tx *sqlitedb.Tx, action string, c Connection) error {
	return s.st.Record(ctx, tx, store.Change{Kind: "connection", Action: action, ID: c.ID, Name: c.Name, Version: c.Version,
		Details: map[string]any{"host": c.Host, "fallback_hosts": c.FallbackHosts, "port": c.Port, "shared": c.Shared, "folder_id": c.FolderID, "profile_id": c.ProfileID,
			"credential_id": c.CredentialID, "access": c.Access, "archived": c.Archived, "options": c.Options.Names()}})
}

// CreateConnection adds a connection, shared or the caller's own.
func (s *Service) CreateConnection(ctx context.Context, in ConnectionInput, shared bool) (x Connection, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return x, err
	}
	owner := c.UserID
	if shared {
		owner = ""
	}
	if err := c.edits(owner, Write, Personal); err != nil {
		return x, err
	}
	if err := in.validate(owner); err != nil {
		return x, err
	}
	err = s.st.Tx(ctx, "connection.create", func(tx *sqlitedb.Tx) error {
		x, err = s.insert(ctx, tx, c, owner, in)
		return err
	})
	return x, err
}

func (s *Service) insert(ctx context.Context, tx *sqlitedb.Tx, c Caller, owner string, in ConnectionInput) (x Connection, err error) {
	if err := s.references(ctx, tx, c, owner, in, nil); err != nil {
		return x, err
	}
	id, err := ulid.NewPrefixed("con")
	if err != nil {
		return x, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO connections (id, name, description, host, fallback_hosts, port, owner_id, folder_id, profile_id, credential_id, username, domain, tags, access, options, archived, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, in.Name, in.Description, in.Host, encode(in.FallbackHosts), in.Port, owner, optional(in.FolderID), optional(in.ProfileID),
		optional(in.CredentialID), in.Username, in.Domain, encode(in.Tags), encode(in.Access), in.Options.Stored(), in.Archived, tx.NowMillis(), tx.NowMillis()); err != nil {
		return x, err
	}
	if x, err = getConnection(ctx, tx, c.UserID, id); err != nil {
		return x, err
	}
	x.Editable = true
	return x, s.recordConnection(ctx, tx, "create", x)
}

// UpdateConnection replaces a connection.
func (s *Service) UpdateConnection(ctx context.Context, id string, in ConnectionInput, check func(Connection) error) (x Connection, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return x, err
	}
	err = s.st.Tx(ctx, "connection.update", func(tx *sqlitedb.Tx) error {
		cur, err := s.visible(ctx, tx, c, id)
		if err != nil {
			return err
		}
		if err := c.edits(cur.owner, Write, Personal); err != nil {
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
		if err := s.references(ctx, tx, c, cur.owner, in, &cur); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE connections SET name = ?, description = ?, host = ?, fallback_hosts = ?, port = ?, folder_id = ?, profile_id = ?, credential_id = ?, username = ?, domain = ?,
			tags = ?, access = ?, options = ?, archived = ?, updated_at = ?, version = version + 1 WHERE id = ?`, in.Name, in.Description, in.Host, encode(in.FallbackHosts), in.Port, optional(in.FolderID),
			optional(in.ProfileID), optional(in.CredentialID), in.Username, in.Domain, encode(in.Tags), encode(in.Access), in.Options.Stored(), in.Archived, tx.NowMillis(), id); err != nil {
			return err
		}
		if x, err = getConnection(ctx, tx, c.UserID, id); err != nil {
			return err
		}
		x.Editable = true
		if err := place(ctx, tx, c, &x); err != nil {
			return err
		}
		return s.recordConnection(ctx, tx, "update", x)
	})
	return x, err
}

// DeleteConnection removes a connection. Its history stays.
func (s *Service) DeleteConnection(ctx context.Context, id string) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.st.Tx(ctx, "connection.delete", func(tx *sqlitedb.Tx) error {
		x, err := s.visible(ctx, tx, c, id)
		if err != nil {
			return err
		}
		if err := c.edits(x.owner, Write, Personal); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM connections WHERE id = ?`, id); err != nil {
			return err
		}
		return s.recordConnection(ctx, tx, "delete", x)
	})
}

// SetFavorites puts the named connections in this order among the caller's
// favorites, adding those that are none yet. It takes none out: a page does not
// name what it does not show, such as an archived or hidden one, or one added
// elsewhere since it was loaded, and the caller must not learn of the hidden.
func (s *Service) SetFavorites(ctx context.Context, ids []string) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.st.Tx(ctx, "favorites.put", func(tx *sqlitedb.Tx) error {
		var named []string
		for _, id := range ids {
			if slices.Contains(named, id) {
				continue
			}
			if _, err := s.visible(ctx, tx, c, id); err != nil {
				return err
			}
			named = append(named, id)
		}
		if len(named) == 0 {
			return nil
		}
		type favorite struct {
			id       string
			position int
		}
		old, err := many(ctx, tx, func(row scanner) (f favorite, err error) { return f, row(&f.id, &f.position) },
			`SELECT connection_id, position FROM favorites WHERE user_id = ? ORDER BY position, connection_id`, c.UserID)
		if err != nil {
			return err
		}
		// The named ones take the numbers that named ones had, in their new
		// order, and those beyond that go to the end. No other number changes:
		// a caller sees the numbers and must not learn from them what is hidden.
		var places []int
		last := 0
		for _, f := range old {
			if slices.Contains(named, f.id) {
				places = append(places, f.position)
			}
			last = f.position
		}
		for len(places) < len(named) {
			last++
			places = append(places, last)
		}
		for i, id := range named {
			if _, err := tx.ExecContext(ctx, `INSERT INTO favorites (user_id, connection_id, position) VALUES (?, ?, ?)
				ON CONFLICT (user_id, connection_id) DO UPDATE SET position = excluded.position`, c.UserID, id, places[i]); err != nil {
				return err
			}
		}
		return s.st.Notify(ctx, tx, store.Change{Kind: "connection", Action: "update", ID: "favorites"})
	})
}

// Favorite adds a connection at the end of the caller's favorites or takes it
// out. It touches that one only, so requests at the same time cannot undo each
// other, and favorites the caller does not see just now, such as archived ones,
// keep their place.
func (s *Service) Favorite(ctx context.Context, id string, on bool) error {
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	return s.st.Tx(ctx, "favorite.put", func(tx *sqlitedb.Tx) error {
		if on {
			if _, err := s.visible(ctx, tx, c, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO favorites (user_id, connection_id, position)
				VALUES (?1, ?2, (SELECT coalesce(max(position), 0) + 1 FROM favorites WHERE user_id = ?1))
				ON CONFLICT (user_id, connection_id) DO UPDATE SET position = excluded.position`, c.UserID, id); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `DELETE FROM favorites WHERE user_id = ? AND connection_id = ?`, c.UserID, id); err != nil {
			// Only the caller's own row: no need to ask whether they see it.
			return err
		}
		return s.st.Notify(ctx, tx, store.Change{Kind: "connection", Action: "update", ID: "favorites"})
	})
}

// Effective resolves the options of a connection for the caller, before the
// policy. session may be nil.
func (s *Service) Effective(ctx context.Context, x Connection, session *options.Options) (options.Effective, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return options.Effective{}, err
	}
	var layers []options.Layer
	if x.ProfileID != "" {
		p, err := getProfile(ctx, s.st.Read(), x.ProfileID)
		if err != nil {
			return options.Effective{}, err
		}
		layers = append(layers, options.Layer{Source: "profile", Name: p.Name, Options: p.Options})
	}
	t, err := loadTree(ctx, s.st.Read())
	if err != nil {
		return options.Effective{}, err
	}
	for _, f := range t.chain(x.FolderID) {
		layers = append(layers, options.Layer{Source: "folder", Name: f.Name, Options: f.Options})
	}
	mine, err := s.userOptions(ctx, c.UserID)
	if err != nil {
		return options.Effective{}, err
	}
	layers = append(layers, options.Layer{Source: "connection", Options: x.Options}, options.Layer{Source: "user", Options: mine.Only(options.Personal)})
	if session != nil {
		layers = append(layers, options.Layer{Source: "session", Options: session.Only(options.Session)})
	}
	return options.Resolve(layers...), nil
}

// Inherited resolves what a connection with this profile and folder has
// before its own options, for the editor.
func (s *Service) Inherited(ctx context.Context, profileID, folderID string) (options.Effective, error) {
	var layers []options.Layer
	if profileID != "" {
		p, err := getProfile(ctx, s.st.Read(), profileID)
		if err != nil {
			return options.Effective{}, err
		}
		layers = append(layers, options.Layer{Source: "profile", Name: p.Name, Options: p.Options})
	}
	if folderID != "" {
		if _, err := s.Folder(ctx, folderID); err != nil { // only one the caller sees
			return options.Effective{}, err
		}
		t, err := loadTree(ctx, s.st.Read())
		if err != nil {
			return options.Effective{}, err
		}
		for _, f := range t.chain(folderID) {
			layers = append(layers, options.Layer{Source: "folder", Name: f.Name, Options: f.Options})
		}
	}
	return options.Resolve(layers...), nil
}

// OwnLogin opens a personal credential the caller chose for a connection.
func (s *Service) OwnLogin(ctx context.Context, x Connection, credentialID string) (Login, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return Login{}, err
	}
	cr, err := getCredential(ctx, s.st.Read(), credentialID)
	if err != nil {
		return Login{}, err
	}
	if cr.owner != c.UserID {
		return Login{}, apperr.New(apperr.CodeNotFound, "you have no such credential of your own")
	}
	x.CredentialID = credentialID
	l, _, err := s.SavedLogin(ctx, x)
	return l, err
}

// Login is what a session signs in with.
type Login struct {
	Username, Domain, Password string

	// credential is where it came from; "" when somebody typed it.
	credential string
}

// goesTo says whether a credential may be used for a host.
func (cr Credential) goesTo(host string) error {
	if len(cr.Hosts) > 0 && !destination.Match(cr.Hosts, host) {
		return apperr.New(apperr.CodeForbidden, "the saved credential may not be used for %s", host)
	}
	return nil
}

// MayUse checks again, before an attempt, that a login may go to a host. What
// somebody typed for the connection may.
func (s *Service) MayUse(ctx context.Context, l Login, host string) error {
	if l.credential == "" {
		return nil
	}
	c, err := s.caller(ctx)
	if err != nil {
		return err
	}
	cr, err := getCredential(ctx, s.st.Read(), l.credential)
	var e *apperr.Error
	if errors.As(err, &e) && e.Code == apperr.CodeNotFound || err == nil && !c.seesCredential(cr) {
		return apperr.New(apperr.CodeForbidden, "you may no longer use the saved credential of this connection")
	}
	if err != nil {
		return err
	}
	return cr.goesTo(host)
}

// SavedLogin opens the credential of a connection for the caller. ok is false
// when it has none and the password must be asked for. One address it may be
// used for is enough: MayUse keeps it from the others.
func (s *Service) SavedLogin(ctx context.Context, x Connection) (l Login, ok bool, err error) {
	c, err := s.caller(ctx)
	if err != nil {
		return l, false, err
	}
	if x.CredentialID == "" {
		own, found, err := s.remembered(ctx, s.st.Read(), c, x)
		if err != nil || !found {
			return Login{Username: x.Username, Domain: x.Domain}, false, err
		}
		x.CredentialID = own.ID
	}
	cr, err := getCredential(ctx, s.st.Read(), x.CredentialID)
	if err != nil {
		return l, false, err
	}
	if !c.seesCredential(cr) {
		return l, false, apperr.New(apperr.CodeForbidden, "you may not use the saved credential of this connection")
	}
	if !slices.ContainsFunc(x.Hosts(), func(h string) bool { return cr.goesTo(h) == nil }) {
		return l, false, cr.goesTo(x.Host)
	}
	password, err := s.open(ctx, cr)
	if err != nil {
		return l, false, err
	}
	l = Login{Username: cr.Username, Domain: cr.Domain, Password: password, credential: cr.ID}
	if l.Username == "" {
		l.Username = x.Username
	}
	if l.Domain == "" {
		l.Domain = x.Domain
	}
	return l, true, s.st.Tx(ctx, "credential.used", func(tx *sqlitedb.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE credentials SET last_used_at = ? WHERE id = ?`, tx.NowMillis(), cr.ID)
		return err
	})
}
