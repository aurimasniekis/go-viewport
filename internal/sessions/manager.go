// Package sessions runs remote desktop sessions: it starts them, keeps them
// while no browser is attached, connects browsers over a WebSocket and ends
// them when a limit, a person or a changed permission says so.
package sessions

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/auth/rbac"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/sse"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/identity"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// Permissions of sessions.
//
//nolint:gochecknoglobals // read-only definitions
var (
	Control          = rbac.Permission{Object: "sessions", Action: "control"}
	ReadAll          = rbac.Permission{Object: "sessions", Action: "read-all"}
	Terminate        = rbac.Permission{Object: "sessions", Action: "terminate"}
	ClipboardSend    = rbac.Permission{Object: "clipboard", Action: "send"}
	ClipboardReceive = rbac.Permission{Object: "clipboard", Action: "receive"}
	Upload           = rbac.Permission{Object: "files", Action: "upload"}
	Download         = rbac.Permission{Object: "files", Action: "download"}
	AudioOutput      = rbac.Permission{Object: "audio", Action: "output"}
)

// Config is what a Manager needs.
type Config struct {
	Store    *store.Store
	Library  *library.Service
	Users    *identity.Users
	Launcher rdp.Launcher
	// Missing is why there is no worker, or nil.
	Missing error
	// Dir keeps uploaded files until their session ends.
	Dir string
	// Origin is what browsers must say they come from.
	Origin string
	// Watch tells when the sign-in behind a request ends.
	Watch    func(*http.Request) sse.Guard
	Resolver destination.Resolver
	// Dial opens the connections that only see whether an address answers; nil:
	// those of the system.
	Dial Dial
	Log  *slog.Logger
}

// Manager holds the running sessions.
type Manager struct {
	Config
	started time.Time
	meters  *meters

	mu       sync.Mutex
	sessions map[string]*Session
	tickets  map[[32]byte]ticket
	closing  bool
	wg       sync.WaitGroup
}

type ticket struct {
	session, user, signIn string
	until                 time.Time
}

// New returns a manager and settles what a previous run left behind.
func New(ctx context.Context, cfg Config) (*Manager, error) {
	m := &Manager{Config: cfg, started: time.Now(), meters: newMeters(), sessions: map[string]*Session{}, tickets: map[[32]byte]ticket{}}
	if err := os.RemoveAll(cfg.Dir); err != nil {
		return nil, fmt.Errorf("remove old uploads: %w", err)
	}
	if err := os.MkdirAll(cfg.Dir, 0o700); err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	for _, q := range []string{
		`UPDATE rdp_sessions SET state = 'disconnected', ended_at = ?, end_reason = 'server_restart', end_message = 'The ViewPort server restarted.', version = version + 1 WHERE ended_at = 0`,
		`UPDATE transfers SET state = 'failed', ended_at = ? WHERE ended_at = 0`,
	} {
		if _, err := cfg.Store.Write().ExecContext(ctx, q, now); err != nil {
			return nil, err
		}
	}
	return m, nil
}

// StartInput asks for a session.
type StartInput struct {
	ConnectionID string `json:"connection_id" required:"false" doc:"Connection of the library; leave it out for a quick connection to host"`
	Host         string `json:"host" required:"false" maxLength:"253"`
	Port         int    `json:"port" required:"false" minimum:"1" maximum:"65535"`
	ProfileID    string `json:"profile_id" required:"false" doc:"Profile for a quick connection"`
	CredentialID string `json:"credential_id" required:"false" doc:"One of your own credentials, in place of a password"`
	Username     string `json:"username" required:"false" maxLength:"255"`
	Domain       string `json:"domain" required:"false" maxLength:"255"`
	Password     string `json:"password,omitempty" required:"false" writeOnly:"true" maxLength:"1024" doc:"Kept in memory while the session lasts, to reconnect. Stored only with remember."`
	Remember     bool   `json:"remember" required:"false" doc:"Save the password for you and this connection, encrypted, once the machine took it"`
	Width        int    `json:"width" required:"false" minimum:"0" maximum:"16384" doc:"Size of the window in pixels"`
	Height       int    `json:"height" required:"false" minimum:"0" maximum:"16384"`
	Scale        int    `json:"scale" required:"false" minimum:"0" maximum:"500" doc:"Scale of the screen in percent"`

	Options *options.Options `json:"options" required:"false" doc:"Choices for this session only"`
}

func (m *Manager) rules(ctx context.Context) (destination.Values, Limits, options.Policy, error) {
	d, err1 := destination.Section.Get(ctx, m.Store.Read())
	l, err2 := Section.Get(ctx, m.Store.Read())
	p, err3 := PolicySection.Get(ctx, m.Store.Read())
	return d, l, p, errors.Join(err1, err2, err3)
}

// limitOf is what a user may do in a session at this moment.
func (m *Manager) limitOf(userID string) options.Limit {
	can := func(p rbac.Permission) bool { return m.Users.Can(userID, p) }
	return options.Limit{ClipboardSend: can(ClipboardSend), ClipboardReceive: can(ClipboardReceive), Upload: can(Upload), Download: can(Download),
		Audio: can(AudioOutput), Control: can(Control)}
}

// Start begins a session for a user and returns at once.
func (m *Manager) Start(ctx context.Context, userID string, in StartInput, clientIP netip.Addr) (View, error) {
	if m.Missing != nil {
		return View{}, apperr.New(apperr.CodeUnavailable, "the server has no RDP worker; an administrator finds the reason under Settings, Health")
	}
	ctx = library.As(ctx, userID)
	rules, limits, _, err := m.rules(ctx)
	if err != nil {
		return View{}, err
	}
	var conn library.Connection
	if in.ConnectionID != "" {
		if !m.Users.Can(userID, library.Connect) {
			return View{}, apperr.New(apperr.CodeForbidden, "you may not open connections")
		}
		if conn, err = m.Library.Connection(ctx, in.ConnectionID); err != nil {
			return View{}, err
		}
		if conn.Archived {
			return View{}, apperr.New(apperr.CodeConflict, "the connection is archived")
		}
	} else {
		if !rules.QuickConnect || !m.Users.Can(userID, library.Quick) {
			return View{}, apperr.New(apperr.CodeForbidden, "you may only open connections of the library")
		}
		conn.Host, conn.Port, conn.ProfileID = destination.Host(in.Host), in.Port, in.ProfileID
		if conn.Port == 0 {
			conn.Port = 3389
		}
		conn.Name = conn.Host
	}
	if err := anyAllowed(rules, conn.Hosts(), conn.Port); err != nil {
		return View{}, m.denied(ctx, conn, conn.Host, err)
	}
	login, err := m.login(ctx, conn, in)
	if err != nil {
		return View{}, err
	}
	remember := in.Remember && in.Password != "" && in.CredentialID == ""
	if remember {
		if err := m.mayRemember(ctx, conn); err != nil {
			return View{}, err
		}
	}
	if in.Options != nil {
		var v apperr.Validation
		in.Options.Check(&v, "options.")
		if err := v.Err(); err != nil {
			return View{}, err
		}
	}
	u, err := m.Users.Get(ctx, userID)
	if err != nil {
		return View{}, err
	}
	id, err := ulid.NewPrefixed("ses")
	if err != nil {
		return View{}, err
	}
	now := time.Now()
	s := &Session{m: m, id: id, userID: userID, username: u.Username, conn: conn, host: conn.Host, hosts: conn.Hosts(), login: login, remember: remember, state: "created", clientIP: clientIP.String(),
		created: now, detached: now, lastInput: now, session: in.Options, windowW: in.Width, windowH: in.Height, scale: in.Scale, resizable: true,
		limits: limits, dir: filepath.Join(m.Dir, id), reads: map[uint32]chan []byte{}}
	if !clientIP.IsValid() {
		s.clientIP = ""
	}
	if err := s.resolveOptions(ctx); err != nil {
		return View{}, err
	}
	if err := m.admit(s, limits); err != nil {
		return View{}, err
	}
	if err := s.insert(ctx); err != nil {
		m.drop(s)
		return View{}, err
	}
	m.meters.started.Inc()
	s.connect()
	return s.View(), nil
}

// login finds out what to sign in with.
func (m *Manager) login(ctx context.Context, conn library.Connection, in StartInput) (library.Login, error) {
	if in.CredentialID != "" {
		return m.Library.OwnLogin(ctx, conn, in.CredentialID)
	}
	if in.Password == "" {
		l, ok, err := m.Library.SavedLogin(ctx, conn)
		if err != nil || ok {
			return l, err
		}
	}
	l := library.Login{Username: strings.TrimSpace(in.Username), Domain: strings.TrimSpace(in.Domain), Password: in.Password}
	if l.Username == "" {
		l.Username, l.Domain = conn.Username, conn.Domain
	}
	var v apperr.Validation
	v.Check(l.Username != "", "username", "is missing")
	v.Check(l.Password != "", "password", "is missing")
	return l, v.Err()
}

func (m *Manager) mayRemember(ctx context.Context, conn library.Connection) error {
	if conn.ID == "" {
		return apperr.New(apperr.CodeInvalid, "a password can only be saved for a connection of the library")
	}
	return m.Library.MayRemember(ctx)
}

// denied notes in the audit log that somebody tried to reach what the rules
// do not allow, and returns err.
func (m *Manager) denied(ctx context.Context, conn library.Connection, host string, err error) error {
	var e *apperr.Error
	if !errors.As(err, &e) || e.Code != apperr.CodeForbidden {
		return err
	}
	return errors.Join(err, m.Store.Tx(ctx, "access.denied", func(tx *sqlitedb.Tx) error {
		return m.Store.Record(ctx, tx, store.Change{Kind: "access", Action: "denied", ID: conn.ID, Name: host,
			Details: map[string]any{"host": host, "port": conn.Port}, Event: map[string]any{"connection_id": conn.ID}})
	}))
}

func (m *Manager) admit(s *Session, l Limits) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closing {
		return apperr.New(apperr.CodeUnavailable, "the server is stopping")
	}
	all, mine, there := 0, 0, 0
	for _, o := range m.sessions {
		if o.over() {
			continue
		}
		all++
		if o.userID == s.userID {
			mine++
		}
		if o.conn.SameMachine(s.conn.ConnectionInput) {
			there++
		}
	}
	switch {
	case mine >= l.MaxPerUser:
		return apperr.New(CodeLimit, "you have %d sessions open, which is the most; close one first", mine)
	case all >= l.MaxSessions:
		return apperr.New(CodeLimit, "the server has %d sessions open, which is the most; try again later", all)
	case l.MaxPerHost > 0 && there >= l.MaxPerHost:
		return apperr.New(CodeLimit, "%s has %d sessions open, which is the most", s.conn.Host, there)
	}
	m.sessions[s.id] = s
	return nil
}

// CodeLimit marks a refusal because too many sessions are open.
const CodeLimit = apperr.CodeRateLimited

func (m *Manager) drop(s *Session) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sessions[s.id] == s {
		delete(m.sessions, s.id)
	}
}

// Get returns a running session of the user.
func (m *Manager) Get(userID, id string) (*Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil && s.userID == userID {
		return s, nil
	}
	return nil, apperr.New(apperr.CodeNotFound, "this session has ended")
}

func (m *Manager) all() []*Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		out = append(out, s)
	}
	return out
}

// Live returns the running sessions of one user, or of all with "".
func (m *Manager) Live(userID string) []View {
	out := []View{}
	for _, s := range m.all() {
		if userID == "" || s.userID == userID {
			v := s.View()
			if s.userID != userID {
				v.Options, v.Problem, v.Hosts = nil, nil, nil
			}
			out = append(out, v)
		}
	}
	slices.SortFunc(out, func(a, b View) int { return b.CreatedAt.Compare(a.CreatedAt) })
	return out
}

// End ends a session. all allows those of other people.
func (m *Manager) End(ctx context.Context, userID, id string, all bool) error {
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	if s == nil || s.userID != userID && !all {
		return apperr.New(apperr.CodeNotFound, "this session has ended")
	}
	reason, message := "user", ""
	if s.userID != userID {
		reason, message = "terminated", "An administrator ended the session."
	}
	s.finish(ctx, "disconnected", reason, message)
	return nil
}

// Ticket allows one browser to attach to a session, once and soon.
func (m *Manager) Ticket(userID, signIn, id string) (string, error) {
	if _, err := m.Get(userID, id); err != nil {
		return "", err
	}
	t := rand.Text()
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	for k, v := range m.tickets {
		if now.After(v.until) {
			delete(m.tickets, k)
		}
	}
	if len(m.tickets) > 10000 {
		return "", apperr.New(apperr.CodeRateLimited, "too many tickets are waiting")
	}
	m.tickets[sha256.Sum256([]byte(t))] = ticket{session: id, user: userID, signIn: signIn, until: now.Add(ticketLife)}
	return t, nil
}

func (m *Manager) redeem(t, id, userID, signIn string) bool {
	key := sha256.Sum256([]byte(t))
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.tickets[key]
	delete(m.tickets, key)
	return ok && time.Now().Before(v.until) && v.session == id && v.user == userID && v.signIn == signIn
}

// ours reports whether a browser's Origin is this installation. localhost and
// the loopback addresses count as the same one, as they do for signing in.
func (m *Manager) ours(origin string) bool {
	if origin == "" {
		return false
	}
	a, err1 := url.Parse(origin)
	b, err2 := url.Parse(m.Origin)
	if err1 != nil || err2 != nil || a.Scheme != b.Scheme {
		return false
	}
	if strings.EqualFold(a.Host, b.Host) {
		return true
	}
	loop := func(h string) bool {
		ip, err := netip.ParseAddr(h)
		return h == "localhost" || err == nil && ip.IsLoopback()
	}
	return a.Port() == b.Port() && loop(a.Hostname()) && loop(b.Hostname())
}

// Run watches over the sessions until ctx ends, and then ends them.
func (m *Manager) Run(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	next := time.Now()
	for {
		select {
		case <-ctx.Done():
			m.Shutdown()
			return
		case now := <-tick.C:
			check := now.After(next)
			if check {
				next = now.Add(recheckEvery)
			}
			for _, s := range m.all() {
				s.watch(ctx, now, check)
			}
		}
	}
}

// Shutdown ends every session and waits for the workers.
func (m *Manager) Shutdown() {
	m.mu.Lock()
	m.closing = true
	m.mu.Unlock()
	for _, s := range m.all() {
		s.finish(store.System(context.Background(), "sessions"), "disconnected", "server_restart", "The ViewPort server stopped.")
	}
	m.wg.Wait()
}

// Check reports whether sessions can start, for the health page.
func (m *Manager) Check(ctx context.Context) error {
	if m.Missing != nil {
		return m.Missing
	}
	_, err := m.Launcher.Version(ctx)
	return err
}

// Query selects history.
type Query struct {
	UserID, ConnectionID, State string
}

const rowColumns = `id, user_id, username, connection_id, connection_name, host, port, remote_user, state, client_ip, created_at, connected_at, ended_at,
	end_reason, end_message, reconnects, bytes_sent, version`

func scanRow(row func(...any) error) (v View, err error) {
	var created, connected, ended int64
	if err = row(&v.ID, &v.UserID, &v.Username, &v.ConnectionID, &v.Name, &v.Host, &v.Port, &v.RemoteUser, &v.State, &v.ClientIP, &created, &connected, &ended,
		&v.EndReason, &v.EndMessage, &v.Reconnects, &v.BytesSent, &v.Version); err != nil {
		return v, err
	}
	v.CreatedAt = sqlitedb.FromMillis(created)
	if connected > 0 {
		v.ConnectedAt = sqlitedb.FromMillis(connected)
	}
	if ended > 0 {
		v.EndedAt = sqlitedb.FromMillis(ended)
	}
	return v, nil
}

// Row returns a session, running or ended, from the database.
func (m *Manager) Row(ctx context.Context, id string) (View, error) {
	v, err := scanRow(m.Store.Read().QueryRowContext(ctx, `SELECT `+rowColumns+` FROM rdp_sessions WHERE id = ?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return v, apperr.New(apperr.CodeNotFound, "there is no such session")
	}
	return v, err
}
