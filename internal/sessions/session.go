package sessions

import (
	"cmp"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/sqlitedb"

	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// Session is one remote desktop of one user.
type Session struct {
	m                    *Manager
	id, userID, username string
	conn                 library.Connection
	clientIP, dir        string
	created              time.Time
	bytes                atomic.Int64

	// saving keeps the writes of a session in order.
	saving sync.Mutex

	mu               sync.Mutex
	login            library.Login
	host             string             // the address in use, or the one that is tried
	good             string             // the address that worked last
	hosts            []string           // all that may be used, in the order of the connection
	cancel           context.CancelFunc // ends an attempt that has no worker yet
	session          *options.Options
	eff              options.Effective
	maxFPS           int
	limits           Limits
	remember         bool // save the password once the machine took it
	state            string
	reason, message  string
	problem          *Problem
	windowW, windowH int // what the browser asked for
	width, height    int // what the remote desktop was told
	scale            int // what the browser asked for
	sentScale        int // what the remote desktop was told
	resizable        bool
	keysOnly         bool
	connected        time.Time // zero: not yet
	since            time.Time // of the current connection
	ended            time.Time
	detached         time.Time // zero while a browser is attached
	lastInput        time.Time
	warned           bool
	failed           time.Time
	tries            int
	reconnects       int
	version          int64
	run              int // counts connections; messages of an older one are ignored
	worker           *rdp.Worker
	timer            *time.Timer
	att              *attachment
	cursor, locks    []byte // sent again to a browser that attaches
	offer            rdp.FileList
	offerMsg         []byte

	files
}

// Problem is why a session is not connected, for people and for the interface.
type Problem struct {
	Class       string               `json:"class" doc:"What kind of problem it is, such as authentication, certificate or timeout"`
	Message     string               `json:"message"`
	Certificate *library.Certificate `json:"certificate,omitempty" doc:"The certificate that is not trusted"`
	Reason      string               `json:"reason,omitempty" doc:"What is wrong with it"`
	Retry       bool                 `json:"retry" doc:"The session can be tried again"`
}

// View is a session as the API shows it.
type View struct {
	ID           string             `json:"id"`
	UserID       string             `json:"user_id"`
	Username     string             `json:"username"`
	ConnectionID string             `json:"connection_id" doc:"Empty for a quick connection"`
	Name         string             `json:"name"`
	Host         string             `json:"host" doc:"The address in use. While the session connects it is the one that is tried."`
	Port         int                `json:"port"`
	Hosts        []string           `json:"hosts,omitempty" doc:"All addresses of a connection that has several, in their order. Only while the session is open, and only for its owner."`
	RemoteUser   string             `json:"remote_user"`
	State        string             `json:"state" enum:"created,authorizing,connecting,connected,detached,reconnecting,disconnected,failed,expired"`
	ClientIP     string             `json:"client_ip"`
	CreatedAt    time.Time          `json:"created_at"`
	ConnectedAt  time.Time          `json:"connected_at,omitzero"`
	EndedAt      time.Time          `json:"ended_at,omitzero"`
	EndReason    string             `json:"end_reason"`
	EndMessage   string             `json:"end_message"`
	Reconnects   int                `json:"reconnects"`
	BytesSent    int64              `json:"bytes_sent"`
	Version      int64              `json:"version"`
	Attached     bool               `json:"attached" doc:"A browser shows it now"`
	Problem      *Problem           `json:"problem,omitempty"`
	Options      *options.Effective `json:"options,omitempty"`
	Width        int                `json:"width,omitempty"`
	Height       int                `json:"height,omitempty"`
	Resizable    bool               `json:"resizable" doc:"The remote desktop changes its size without a new connection"`
	KeysOnly     bool               `json:"keys_only" doc:"The machine takes no characters, only the keys of its keyboard layout"`
	Attempt      int                `json:"attempt,omitempty" doc:"Which try to reconnect this is"`
	MaxText      int                `json:"max_text,omitempty" doc:"The longest clipboard text in bytes"`
	MaxFile      int64              `json:"max_file,omitempty" doc:"The largest file in bytes"`
}

func (s *Session) view() View {
	eff := s.eff
	state := s.state
	if state == "connected" && s.att == nil {
		state = "detached"
	}
	var hosts []string
	if len(s.hosts) > 1 {
		hosts = s.hosts
	}
	return View{ID: s.id, UserID: s.userID, Username: s.username, ConnectionID: s.conn.ID, Name: s.conn.Name, Host: s.host, Port: s.conn.Port, Hosts: hosts,
		RemoteUser: s.login.Username, State: state, ClientIP: s.clientIP, CreatedAt: s.created.UTC(), ConnectedAt: utc(s.connected), EndedAt: utc(s.ended),
		EndReason: s.reason, EndMessage: s.message, Reconnects: s.reconnects, BytesSent: s.bytes.Load(), Version: s.version, Attached: s.att != nil,
		Problem: s.problem, Options: &eff, Width: s.width, Height: s.height, Resizable: s.resizable, KeysOnly: s.keysOnly, Attempt: s.tries,
		MaxText: s.limits.ClipboardKiB << 10, MaxFile: int64(s.limits.FileMiB) << 20}
}

func utc(t time.Time) time.Time {
	if t.IsZero() {
		return t
	}
	return t.UTC()
}

// View returns the session as it is now.
func (s *Session) View() View {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.view()
}

// over reports whether the session no longer counts against the limits.
func (s *Session) over() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.ended.IsZero()
}

// resolveOptions computes the options from what is configured now.
func (s *Session) resolveOptions(ctx context.Context) error {
	_, limits, policy, err := s.m.rules(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	chosen := s.session
	s.mu.Unlock()
	ctx = library.As(ctx, s.userID)
	conn := s.conn
	if conn.ID != "" {
		// Somebody may have restricted it since the session began.
		if conn, err = s.m.Library.Connection(ctx, conn.ID); err != nil {
			return err
		}
	}
	eff, err := s.m.Library.Effective(ctx, conn, chosen)
	if err != nil {
		return err
	}
	eff.Restrict(policy, s.m.limitOf(s.userID))
	s.mu.Lock()
	defer s.mu.Unlock()
	s.eff, s.limits, s.maxFPS = eff, limits, policy.MaxFPS
	return nil
}

// target is the size the remote desktop should have.
func (s *Session) target() (w, h, scale int) {
	o := s.eff.Options
	w, h, scale = s.windowW, s.windowH, s.scale
	if *o.DisplayMode == "fixed" || w == 0 || h == 0 {
		w, h, scale = *o.Width, *o.Height, 100
	}
	if !*o.HiDPI {
		scale = 100
	}
	scale = min(max(scale, 100), 500)
	fw, fh := fitPixels(w, h, *o.MaxPixels)
	// A smaller desktop is enlarged to the window again, so its text shrinks with
	// it. The height tells the factor: the width also loses an odd pixel.
	if fh < h {
		scale = max((scale*fh+h/2)/h, 100)
	}
	return fw, fh, scale
}

// fitPixels brings a size into what RDP allows and below the limit, keeping
// its proportions.
func fitPixels(w, h, limit int) (int, int) {
	for w*h > limit {
		w, h = w*98/100, h*98/100
	}
	w, h = min(max(w, 200), 8192), min(max(h, 200), 8192)
	return w &^ 1, h
}

func (s *Session) setState(state string) {
	s.state = state
	s.version++
}

func (s *Session) background() context.Context {
	return store.System(context.Background(), "sessions")
}

// insert writes the row of a new session, with the user as the actor.
func (s *Session) insert(ctx context.Context) error {
	s.saving.Lock()
	defer s.saving.Unlock()
	s.mu.Lock()
	s.version = 1
	v := s.view()
	s.mu.Unlock()
	return s.m.Store.Tx(ctx, "session.create", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO rdp_sessions (id, user_id, username, connection_id, connection_name, host, port, remote_user, state, client_ip, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, v.ID, v.UserID, v.Username, v.ConnectionID, v.Name, v.Host, v.Port, v.RemoteUser, v.State, v.ClientIP, v.CreatedAt.UnixMilli()); err != nil {
			return err
		}
		return s.record(ctx, tx, "create", v)
	})
}

func (s *Session) record(ctx context.Context, tx *sqlitedb.Tx, action string, v View) error {
	c := store.Change{Kind: "session", Action: action, ID: v.ID, Name: v.Name, Version: v.Version,
		Details: map[string]any{"connection_id": v.ConnectionID, "user": v.Username, "host": v.Host, "port": v.Port, "reason": v.EndReason},
		Event:   map[string]any{"id": v.ID, "connection_id": v.ConnectionID, "user_id": v.UserID, "state": v.State, "reason": v.EndReason}}
	if action == "" {
		return s.m.Store.Notify(ctx, tx, c)
	}
	return s.m.Store.Record(ctx, tx, c)
}

// save writes the session as it is now. action is what the audit log and the
// events say happened; "" only refreshes open pages.
func (s *Session) save(ctx context.Context, action string) {
	s.saving.Lock()
	defer s.saving.Unlock()
	v := s.View()
	ms := func(t time.Time) int64 {
		if t.IsZero() {
			return 0
		}
		return t.UnixMilli()
	}
	err := s.m.Store.Tx(ctx, "session.save", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE rdp_sessions SET state = ?, host = ?, remote_user = ?, connected_at = ?, ended_at = ?, end_reason = ?, end_message = ?, reconnects = ?, bytes_sent = ?, version = ? WHERE id = ?`,
			v.State, v.Host, v.RemoteUser, ms(v.ConnectedAt), ms(v.EndedAt), v.EndReason, v.EndMessage, v.Reconnects, v.BytesSent, v.Version, v.ID); err != nil {
			return err
		}
		return s.record(ctx, tx, action, v)
	})
	if err != nil {
		s.m.Log.Error("a session could not be saved", "session", s.id, "error", err)
	}
}

// tell sends the session to the attached browser. The caller holds mu.
func (s *Session) tell() {
	if s.att != nil {
		s.att.push(laneControl, append([]byte{msgSession}, rdp.JSON(s.view())...))
	}
}

// connect starts a connection to the remote machine in the background.
func (s *Session) connect() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.ended.IsZero() || s.worker != nil {
		return
	}
	s.run++
	run := s.run
	s.problem = nil
	if s.tries == 0 {
		s.setState("authorizing")
	}
	s.tell()
	ctx, cancel := context.WithCancel(s.background())
	s.cancel = cancel
	s.m.wg.Go(func() {
		defer cancel()
		if err := s.open(ctx, run); err != nil {
			s.closed(run, failureOf(err), "")
		}
	})
}

func failureOf(err error) *rdp.Failure {
	var none *unreached
	if errors.As(err, &none) {
		return none.failure()
	}
	f := &rdp.Failure{Class: "server", Message: "ViewPort could not start the connection."}
	var e *apperr.Error
	if errors.As(err, &e) {
		f.Message = e.Message
		switch e.Code {
		case "dns":
			f.Class = "dns"
		case apperr.CodeForbidden:
			f.Class = "denied"
		case apperr.CodeNotFound:
			f.Class = "revoked"
		}
	}
	var b *barred
	if errors.As(err, &b) {
		f.Brief = b.brief
	}
	return f
}

// open checks the rules as they are now, finds an address that answers and
// starts a worker.
func (s *Session) open(ctx context.Context, run int) error {
	hosts, err := s.authorized(ctx)
	if err != nil {
		return err
	}
	if err := s.resolveOptions(ctx); err != nil {
		return err
	}
	at, err := s.reach(ctx, run, hosts)
	if err != nil {
		return err
	}
	pins, err := s.m.Library.Pins(ctx, at.host, s.conn.Port)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.run != run || !s.ended.IsZero() {
		return nil
	}
	o := s.eff.Options
	s.width, s.height, s.sentScale = s.target()
	sendText, receiveText := options.Directions(*o.Clipboard)
	sendFiles, receiveFiles := options.Directions(*o.Files)
	layout, _ := options.LayoutID(*o.KeyboardLayout)
	start := rdp.Start{
		Host: at.host, Port: s.conn.Port, Address: at.addr.String(), Username: s.login.Username, Domain: s.login.Domain, Password: s.login.Password,
		Width: s.width, Height: s.height, Scale: s.sentScale, RequireNLA: *o.RequireNLA, Pins: pins, PinsOnly: *o.PinnedOnly || len(pins) > 0,
		KeyboardLayout: layout, ClientName: *o.ClientName, AdminSession: *o.AdminSession, AlternateShell: *o.AlternateShell, WorkDir: *o.WorkDir,
		LoadBalanceInfo: *o.LoadBalanceInfo, Audio: *o.Audio, LowBandwidth: *o.Quality == "low_bandwidth",
		Experience: rdp.Experience{Wallpaper: *o.Wallpaper, Themes: *o.Themes, Animations: *o.Animations, WindowDrag: *o.WindowDrag,
			FontSmoothing: *o.FontSmoothing, Composition: *o.Composition},
		Clipboard: rdp.ClipboardRules{SendText: sendText, ReceiveText: receiveText, SendFiles: sendFiles, ReceiveFiles: receiveFiles, MaxText: s.limits.ClipboardKiB << 10},
		Quality:   options.EncodingOf(o, s.maxFPS), TimeoutSeconds: at.seconds,
	}
	var failure *rdp.Failure
	reason, stood := "", false
	w, err := s.m.Launcher.Launch(start, func(msg []byte) {
		switch msg[0] {
		case rdp.Error:
			failure = &rdp.Failure{}
			if json.Unmarshal(msg[1:], failure) != nil {
				failure = nil
			}
		case rdp.State:
			var c rdp.StateChange
			if json.Unmarshal(msg[1:], &c) != nil {
				return
			}
			if c.State == "closed" {
				reason = c.Reason
			}
			stood = stood || c.State == "connected"
			s.changed(run, c)
		default:
			s.receive(run, msg)
		}
	})
	if err != nil {
		return err
	}
	s.worker = w
	if s.att == nil {
		w.Send(rdp.View, []byte{0})
	} else if s.att.decodes {
		w.Send(rdp.Decodes, []byte{1})
	}
	s.m.wg.Go(func() {
		<-w.Done()
		if failure == nil && reason == "" {
			failure = &rdp.Failure{Class: "worker", Message: "The part of ViewPort that speaks RDP stopped unexpectedly."}
		}
		if failure != nil && !stood && len(at.missed) > 0 && slices.Contains(unreachable, failure.Class) {
			failure = (&unreached{append(at.missed, miss{at.host, failure.Class})}).failure()
		}
		s.closed(run, failure, reason)
	})
	return nil
}

// changed follows the worker's states.
func (s *Session) changed(run int, c rdp.StateChange) {
	s.mu.Lock()
	if s.run != run || !s.ended.IsZero() {
		s.mu.Unlock()
		return
	}
	switch c.State {
	case "connected":
		now := time.Now()
		first := s.connected.IsZero()
		if first {
			s.connected, s.lastInput = now, now
		} else if s.tries > 0 {
			s.reconnects++
		}
		moved := !first && s.good != s.host
		s.good = s.host
		s.since, s.problem = now, nil
		s.cursor, s.locks, s.offerMsg = nil, nil, nil
		s.setState("connected")
		s.offerAgain()
		s.tell()
		remember, login := s.remember, s.login
		s.remember = false
		s.mu.Unlock()
		if remember {
			if err := s.m.Library.Remember(library.As(s.background(), s.userID), s.conn, login); err != nil {
				s.m.Log.Error("a password could not be saved", "session", s.id, "error", err)
			}
		}
		if first {
			s.m.meters.connected.Inc()
			s.save(s.background(), "connected")
		} else {
			s.m.meters.reconnected.Inc()
			action := ""
			if moved {
				action = "reconnected" // the audit log has every address that was used
			}
			s.save(s.background(), action)
		}
		return
	case "keys_only":
		s.keysOnly = true
		s.tell()
	case "resize_unsupported":
		s.resizable = false
		s.tell()
	}
	s.mu.Unlock()
}

// Ends of a connection that a new one can mend.
//
//nolint:gochecknoglobals // read-only table
var temporary = []string{"transport", "closed", "timeout", "unreachable", "refused", "worker", "protocol", "dns"}

// closed decides what follows when a connection ended or never began.
func (s *Session) closed(run int, f *rdp.Failure, reason string) {
	s.mu.Lock()
	if s.run != run || !s.ended.IsZero() {
		s.mu.Unlock()
		return
	}
	s.worker = nil
	s.abortReads()
	if f == nil && reason == "resize" {
		s.tries, s.state = 1, "reconnecting"
		s.tell()
		s.mu.Unlock()
		s.connect()
		return
	}
	if f == nil {
		s.mu.Unlock()
		s.finish(s.background(), "disconnected", reason, endMessage(reason))
		return
	}
	s.m.meters.failures.WithLabelValues(f.Class).Inc()
	if !s.since.IsZero() && time.Since(s.since) > stableAfter {
		s.tries = 0
	}
	if s.since.IsZero() && (f.Class == "denied" || slices.Contains(unreachable, f.Class)) {
		s.host = cmp.Or(s.good, s.conn.Host) // none of them is in use
	}
	s.since = time.Time{}
	host := s.host
	if !s.connected.IsZero() && *s.eff.Options.AutoReconnect && slices.Contains(temporary, f.Class) && s.tries < s.limits.ReconnectAttempts {
		s.tries++
		s.setState("reconnecting")
		s.problem = &Problem{Class: f.Class, Message: f.Message}
		s.timer = time.AfterFunc(backoff(s.tries), s.connect)
		s.tell()
		s.mu.Unlock()
		s.save(s.background(), "")
		return
	}
	s.mu.Unlock()

	p := &Problem{Class: f.Class, Message: f.Message, Retry: true}
	if f.Class == "certificate" && f.Certificate != nil {
		p.Reason = f.Certificate.Problem
		if der, err := hex.DecodeString(f.Certificate.DER); err == nil {
			c, changed, err := s.m.Library.Seen(s.background(), host, s.conn.Port, der)
			if err == nil {
				p.Certificate = &c
			}
			if changed {
				p.Class = "certificate_changed"
				p.Message = "The machine shows another certificate than the one that is trusted. Your password was not sent."
			}
		}
	}
	if slices.Contains([]string{"denied", "revoked", "redirected", "replaced", "remote_idle", "remote_limit"}, f.Class) {
		p.Retry = false
	}
	if !p.Retry {
		s.mu.Lock()
		s.problem = p
		s.mu.Unlock()
		s.finish(s.background(), "failed", p.Class, cmp.Or(f.Brief, p.Message))
		return
	}
	// The session waits for a while: with the certificate trusted or another
	// password it goes on.
	s.mu.Lock()
	if !s.ended.IsZero() {
		s.mu.Unlock()
		return
	}
	s.problem, s.failed, s.tries = p, time.Now(), 0
	s.reason, s.message = p.Class, cmp.Or(f.Brief, p.Message)
	s.setState("failed")
	s.tell()
	s.mu.Unlock()
	s.save(s.background(), "failed")
}

func backoff(try int) time.Duration {
	return min(time.Second<<(try-1), 15*time.Second)
}

func endMessage(reason string) string {
	switch reason {
	case "signed_out":
		return "You signed out of the remote machine."
	case "remote":
		return "The remote machine ended the session."
	}
	return ""
}

// Retry connects a session that failed again, with a new password if given.
func (s *Session) Retry(ctx context.Context, username, domain, password string, remember bool) error {
	remember = remember && password != ""
	if remember {
		if err := s.m.mayRemember(library.As(ctx, s.userID), s.conn); err != nil {
			return err
		}
	}
	s.mu.Lock()
	if s.failed.IsZero() || !s.ended.IsZero() {
		s.mu.Unlock()
		return apperr.New(apperr.CodeConflict, "the session is not waiting to be tried again")
	}
	if password != "" {
		s.login, s.remember = library.Login{Username: s.login.Username, Domain: s.login.Domain, Password: password}, remember
		if username != "" {
			s.login.Username, s.login.Domain = username, domain
		}
	}
	s.failed, s.reason, s.message, s.tries = time.Time{}, "", "", 0
	s.mu.Unlock()
	s.connect()
	return nil
}

// Restart connects again, for options that need a new connection or another
// size of a desktop that cannot change it.
func (s *Session) Restart(w, h int) error {
	s.mu.Lock()
	if s.worker == nil || s.connected.IsZero() || !s.ended.IsZero() {
		s.mu.Unlock()
		return apperr.New(apperr.CodeConflict, "the session is not connected")
	}
	if w > 0 && h > 0 {
		s.windowW, s.windowH = w, h
	}
	old := s.worker
	s.run++ // what the old one still says does not count
	s.worker, s.tries, s.state = nil, 1, "reconnecting"
	s.abortReads()
	s.tell()
	s.mu.Unlock()
	old.Stop()
	s.connect()
	return nil
}

// finish ends the session for good.
func (s *Session) finish(ctx context.Context, state, reason, message string) {
	s.mu.Lock()
	if !s.ended.IsZero() {
		s.mu.Unlock()
		return
	}
	s.ended, s.reason, s.message = time.Now(), reason, message
	s.setState(state)
	w, att := s.worker, s.att
	s.worker = nil
	if s.timer != nil {
		s.timer.Stop()
	}
	if s.cancel != nil {
		s.cancel()
	}
	s.login.Password = ""
	s.abortReads()
	s.tell()
	s.att = nil
	s.mu.Unlock()
	if w != nil {
		w.Stop()
	}
	if att != nil {
		att.finish()
	}
	s.m.meters.duration.Observe(time.Since(s.created).Seconds())
	s.save(ctx, state)
	s.closeTransfers(ctx)
	if err := os.RemoveAll(s.dir); err != nil {
		s.m.Log.Error("uploads of a session could not be removed", "session", s.id, "error", err)
	}
	s.m.drop(s)
}

// authorized checks that the user may still have this session, and returns the
// addresses it may use. One that was added since it began is not among them:
// nobody chose to send the password there.
func (s *Session) authorized(ctx context.Context) ([]string, error) {
	ctx = library.As(ctx, s.userID)
	s.mu.Lock()
	using := ""
	if s.worker != nil {
		using = s.host
	}
	s.mu.Unlock()
	if s.conn.ID == "" {
		rules, _, _, err := s.m.rules(ctx)
		if err != nil {
			return nil, err
		}
		if u, err := s.m.Users.Get(ctx, s.userID); err != nil || u.Disabled || !rules.QuickConnect || !s.m.Users.Can(s.userID, library.Quick) {
			return nil, errors.Join(err, apperr.New(apperr.CodeNotFound, "you may no longer open this connection"))
		}
		return s.conn.Hosts(), rules.CheckName(s.conn.Host, s.conn.Port)
	}
	if !s.m.Users.Can(s.userID, library.Connect) {
		return nil, apperr.New(apperr.CodeNotFound, "you may no longer open this connection")
	}
	c, err := s.m.Library.Connection(ctx, s.conn.ID)
	if err != nil {
		return nil, apperr.New(apperr.CodeNotFound, "you may no longer open this connection")
	}
	hosts := slices.DeleteFunc(c.Hosts(), func(h string) bool { return !slices.Contains(s.conn.Hosts(), h) })
	if c.Port != s.conn.Port || len(hosts) == 0 || using != "" && !slices.Contains(hosts, using) {
		return nil, apperr.New(apperr.CodeNotFound, "the connection now leads to another machine")
	}
	rules, _, _, err := s.m.rules(ctx)
	if err != nil {
		return nil, err
	}
	if using != "" {
		return hosts, rules.CheckName(using, s.conn.Port)
	}
	return hosts, anyAllowed(rules, hosts, s.conn.Port)
}

// watch applies the limits. It runs each second.
func (s *Session) watch(ctx context.Context, now time.Time, check bool) {
	s.mu.Lock()
	l, live := s.limits, s.ended.IsZero()
	detached, failed, input, created := s.detached, s.failed, s.lastInput, s.created
	s.mu.Unlock()
	if !live {
		return
	}
	bg := s.background()
	expire := func(reason, message string) { s.finish(bg, "expired", reason, message) }
	switch {
	case !failed.IsZero() && (now.Sub(failed) > retryLife || !detached.IsZero() && detached.After(failed)):
		s.mu.Lock()
		reason, message := s.reason, s.message
		s.mu.Unlock()
		s.finish(bg, "failed", reason, message)
		return
	case !detached.IsZero() && now.Sub(detached) > time.Duration(l.DetachSeconds)*time.Second+ticketLife*b2d(detached.Equal(created)):
		expire("detached", "No browser came back to the session in time.")
		return
	case l.MaxHours > 0 && now.Sub(created) > time.Duration(l.MaxHours)*time.Hour:
		expire("max_duration", "The session reached the longest time that is allowed.")
		return
	case l.IdleMinutes > 0 && now.Sub(input) > time.Duration(l.IdleMinutes)*time.Minute:
		expire("idle", "The session ended because nobody used it.")
		return
	}
	s.warn(now, l)
	s.sweep(ctx, now)
	if !check {
		return
	}
	if _, err := s.authorized(bg); err != nil {
		var e *apperr.Error
		if errors.As(err, &e) {
			s.finish(bg, "disconnected", "revoked", "The session ended because you may no longer open this connection.")
		}
		return
	}
	s.reapply(bg)
}

func b2d(b bool) time.Duration {
	if b {
		return 1
	}
	return 0
}

// warn tells the browser once that the session is about to end.
func (s *Session) warn(now time.Time, l Limits) {
	s.mu.Lock()
	defer s.mu.Unlock()
	left := func(limit time.Duration, since time.Time) (time.Duration, bool) {
		d := limit - now.Sub(since)
		return d, limit > 0 && d < warnBefore && limit > warnBefore
	}
	kind := ""
	d, soon := left(time.Duration(l.IdleMinutes)*time.Minute, s.lastInput)
	if soon {
		kind = "idle"
	} else if d, soon = left(time.Duration(l.MaxHours)*time.Hour, s.created); soon {
		kind = "max_duration"
	}
	if kind == "" {
		s.warned = false
		return
	}
	if !s.warned && s.att != nil {
		s.warned = true
		s.att.push(laneControl, append([]byte{msgNotice}, rdp.JSON(map[string]any{"kind": kind, "seconds": int(d.Seconds())})...))
	}
}

// Change is what became of one option somebody changed in a running session.
type Change struct {
	Name   string `json:"name"`
	Result string `json:"result" enum:"applied,reconnect,restricted" doc:"applied: at once. reconnect: with the next connection. restricted: the policy or your permissions keep it as it is."`
}

// SetOptions changes the choices for this session.
func (s *Session) SetOptions(ctx context.Context, in options.Options) (View, []Change, error) {
	var v apperr.Validation
	in.Check(&v, "")
	for _, n := range in.Names() {
		v.Check(slices.Contains(options.Session, n), n, "cannot be changed for one session")
	}
	if err := v.Err(); err != nil {
		return View{}, nil, err
	}
	s.mu.Lock()
	merged := in
	if s.session != nil {
		merged = s.session.Merge(in)
	}
	s.session = &merged
	hidpi := *s.eff.Options.HiDPI
	s.mu.Unlock()
	if err := s.resolveOptions(ctx); err != nil {
		return View{}, nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	changes := []Change{}
	for _, n := range in.Names() {
		c := Change{Name: n, Result: "reconnect"}
		if s.eff.Origins[n].Source == "policy" || !s.eff.Options.Has(n, in) {
			c.Result = "restricted"
		} else if s.worker == nil || slices.Contains(options.Live, n) && (s.resizable || n != "hidpi" && n != "phone_room") {
			// These two may change only the text scale, which the panel cannot see
			// on a desktop that keeps its size.
			c.Result = "applied"
		}
		changes = append(changes, c)
	}
	// A browser sends its size again when high density changes. A resize from
	// here as well would be a second one, with the old size.
	s.applyLive(s.att == nil || *s.eff.Options.HiDPI == hidpi)
	s.tell()
	return s.view(), changes, nil
}

// applyLive brings a running connection to the options. The caller holds mu.
func (s *Session) applyLive(resize bool) {
	if s.worker == nil {
		return
	}
	s.worker.Send(rdp.Quality, rdp.JSON(options.EncodingOf(s.eff.Options, s.maxFPS)))
	if resize {
		s.resizeLocked()
	}
}

// reapply takes over a policy or permission that changed meanwhile.
func (s *Session) reapply(ctx context.Context) {
	s.mu.Lock()
	before := s.eff.Options.Stored()
	s.mu.Unlock()
	if err := s.resolveOptions(ctx); err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.eff.Options.Stored() != before {
		s.applyLive(true)
		s.tell()
	}
}
