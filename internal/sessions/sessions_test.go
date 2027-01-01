package sessions_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/aurimasniekis/go-viewport/internal/app"
	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
	"github.com/aurimasniekis/go-viewport/internal/sessions"
)

type object = map[string]any

type dns struct{}

func (dns) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("10.0.0.5")}, nil
}

func server(t *testing.T) *apptest.Server {
	t.Helper()
	return serverWith(t, fakePath(t))
}

func serverWith(t *testing.T, worker string) *apptest.Server {
	t.Helper()
	s := apptest.NewWith(t, func(o *app.Options) { o.Resolver = dns{} }, func(c *config.Config) { c.RDP.Worker = worker })
	s.Work()
	return s
}

// browser is a page that shows a session.
type browser struct {
	t    *testing.T
	conn *websocket.Conn
	got  chan []byte
	err  error
}

func dial(t *testing.T, s *apptest.Server, c *apptest.Client, id, ticket, origin string) (*browser, *http.Response) {
	t.Helper()
	conn, res, err := websocket.Dial(t.Context(), strings.Replace(s.URL, "http", "ws", 1)+"/api/v1/sessions/"+id+"/ws", &websocket.DialOptions{
		HTTPClient: c.HTTP(), Subprotocols: []string{sessions.Subprotocol, "ticket." + ticket}, HTTPHeader: http.Header{"Origin": {origin}},
	})
	if err != nil {
		return nil, res
	}
	conn.SetReadLimit(64 << 20)
	b := &browser{t: t, conn: conn, got: make(chan []byte, 1000)}
	go func() {
		defer close(b.got)
		for {
			_, m, err := conn.Read(context.Background())
			if err != nil {
				b.err = err
				return
			}
			b.got <- m
		}
	}()
	t.Cleanup(func() { _ = conn.CloseNow() })
	return b, res
}

func ticketFor(c *apptest.Client, id string) string {
	var t sessions.Ticket
	c.Want(200, "POST", "/api/v1/sessions/"+id+"/attach", nil, &t)
	return t.Ticket
}

func attach(t *testing.T, s *apptest.Server, c *apptest.Client, id string) *browser {
	t.Helper()
	b, res := dial(t, s, c, id, ticketFor(c, id), s.URL)
	if b == nil {
		t.Fatalf("attach: %v", res)
	}
	return b
}

// until reads messages of one kind until ok holds.
func (b *browser) until(what string, kind byte, ok func([]byte) bool) {
	b.t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case m, open := <-b.got:
			if !open {
				b.t.Fatalf("%s: the connection ended: %v", what, b.err)
			}
			if m[0] == kind && ok(m[1:]) {
				return
			}
		case <-timeout:
			b.t.Fatalf("%s did not come", what)
		}
	}
}

func (b *browser) text(want string) {
	b.t.Helper()
	b.until("the text "+want, 0x20, func(m []byte) bool { return string(m) == want })
}

func (b *browser) state(want string) (v sessions.View) {
	b.t.Helper()
	b.until("the state "+want, 0x50, func(m []byte) bool {
		v = sessions.View{}
		if err := json.Unmarshal(m, &v); err != nil {
			b.t.Fatal(err)
		}
		return v.State == want
	})
	return v
}

func (b *browser) closed(want int) {
	b.t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case _, open := <-b.got:
			if !open {
				if got := int(websocket.CloseStatus(b.err)); got != want {
					b.t.Fatalf("closed with %d (%v), want %d", got, b.err, want)
				}
				return
			}
		case <-timeout:
			b.t.Fatal("the connection was not closed")
		}
	}
}

func (b *browser) send(m ...byte) {
	b.t.Helper()
	if err := b.conn.Write(b.t.Context(), websocket.MessageBinary, m); err != nil {
		b.t.Fatal(err)
	}
}

func (b *browser) say(kind byte, text string) { b.t.Helper(); b.send(append([]byte{kind}, text...)...) }

func connection(c *apptest.Client, extra object) string {
	body := object{"name": "PC", "host": "pc.example.com"}
	for k, v := range extra {
		body[k] = v
	}
	var out struct{ ID string }
	c.Want(201, "POST", "/api/v1/connections?shared=true", body, &out)
	return out.ID
}

func start(c *apptest.Client, conn, user, password string) string {
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": user, "password": password, "width": 1001, "height": 700}, &v)
	return v.ID
}

func TestASessionFromStartToEnd(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, nil)
	id := start(c, conn, "ona", "right")
	b := attach(t, s, c, id)
	v := b.state("connected")
	if v.RemoteUser != "ona" || v.Width != 1000 || v.Height != 700 || !v.Attached {
		t.Errorf("got %+v", v)
	}
	b.send(0x82, 4, 1, 0, 30)
	b.text("82 0401001e")
	b.say(0x90, "Žąsys 🦆")
	b.text("text Žąsys 🦆")
	b.send(0x83, 0x40, 0x06, 0x84, 0x03, 100, 0, 0, 0)
	b.text("83 4006840364000000")
	b.send(0x9e, 1, 2, 3)
	b.until("the echo", 0x5e, func(m []byte) bool { return bytes.Equal(m, []byte{1, 2, 3}) })
	c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	b.state("disconnected")
	b.closed(4000)
	var row sessions.View
	c.Want(200, "GET", "/api/v1/sessions/"+id, nil, &row)
	if row.State != "disconnected" || row.EndReason != "user" || row.ConnectedAt.IsZero() || row.EndedAt.IsZero() {
		t.Errorf("got %+v", row)
	}
	var log bytes.Buffer
	res := c.Do(t.Context(), "GET", "/api/v1/audit-events?limit=100", nil, nil)
	_, _ = io.Copy(&log, res.Body)
	_ = res.Body.Close()
	if a := log.String(); !strings.Contains(a, "session.connected") || strings.Contains(a, "right\"") || strings.Contains(a, "Žąsys") {
		t.Errorf("the audit log holds %s", a)
	}
}

func TestSomebodySignsOutOfTheRemoteMachine(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	b := attach(t, s, c, start(c, connection(c, nil), "ona", "right"))
	b.state("connected")
	b.say(0x90, "sign out")
	if v := b.state("disconnected"); v.EndReason != "signed_out" {
		t.Errorf("got %+v", v)
	}
}

func TestAWrongPasswordCanBeTriedAgain(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "wrong")
	b := attach(t, s, c, id)
	if v := b.state("failed"); v.Problem == nil || v.Problem.Class != "authentication" || !v.Problem.Retry {
		t.Errorf("got %+v", v.Problem)
	}
	c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{"password": "right"}, nil)
	b.state("connected")
	c.Want(409, "POST", "/api/v1/sessions/"+id+"/retry", object{}, nil)
}

// Only a password the machine took is saved, for one person and one machine.
func TestAPasswordIsRemembered(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, nil)
	saved := func(c *apptest.Client) bool {
		var out sessions.Status
		c.Want(200, "GET", "/api/v1/connections/"+conn+"/status", nil, &out)
		return out.SavedLogin
	}
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona", "password": "wrong", "remember": true}, &v)
	b := attach(t, s, c, v.ID)
	b.state("failed")
	if saved(c) {
		t.Error("a wrong password was saved")
	}
	c.Want(200, "POST", "/api/v1/sessions/"+v.ID+"/retry", object{"password": "right", "remember": true}, nil)
	b.state("connected")
	for end := time.Now().Add(5 * time.Second); !saved(c); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the password was not saved")
		}
	}
	c.Want(204, "DELETE", "/api/v1/sessions/"+v.ID, nil, nil)

	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn}, &v)
	if v := attach(t, s, c, v.ID).state("connected"); v.RemoteUser != "ona" {
		t.Errorf("signed in as %q", v.RemoteUser)
	}
	c.Want(201, "POST", "/api/v1/users", object{"username": "jonas", "password": "correct horse battery staple", "roles": []string{"editor"}}, nil)
	other := s.SignIn("jonas", "correct horse battery staple")
	if saved(other) {
		t.Error("somebody else has it too")
	}
	other.Want(422, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona"}, nil)

	// Whoever changes the address does not get the password sent there.
	c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": "elsewhere.example.com"}, nil)
	if saved(c) {
		t.Error("it would go to another machine")
	}
	c.Want(422, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona"}, nil)
}

func TestCertificates(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, nil)
	id := start(c, conn, "hidden", "right")
	b := attach(t, s, c, id)
	v := b.state("failed")
	if v.Problem.Class != "certificate" || v.Problem.Certificate == nil || v.Problem.Certificate.Trusted {
		t.Fatalf("got %+v", v.Problem)
	}
	c.Want(200, "POST", "/api/v1/certificates/"+v.Problem.Certificate.ID+"/trust", object{}, nil)
	c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{}, nil)
	b.state("connected")

	id = start(c, conn, "renewed", "right")
	b = attach(t, s, c, id)
	if v := b.state("failed"); v.Problem.Class != "certificate_changed" {
		t.Errorf("got %+v", v.Problem)
	}
}

func TestABrokenConnectionIsMadeAgainAFewTimes(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	c.Put(200, "/api/v1/settings/sessions", object{"max_sessions": 10, "max_per_user": 3, "max_per_host": 0, "detach_seconds": 60, "idle_minutes": 30, "max_hours": 12,
		"reconnect_attempts": 2, "clipboard_kib": 100, "file_mib": 10, "session_files_mib": 10, "transfers": 2}, nil)
	b := attach(t, s, c, start(c, connection(c, nil), "flaky", "right"))
	b.state("connected")
	if v := b.state("reconnecting"); v.Attempt != 1 {
		t.Errorf("got attempt %d", v.Attempt)
	}
	b.state("connected")
	b.state("reconnecting")
	if v := b.state("failed"); v.Problem.Class != "transport" || v.Reconnects != 2 {
		t.Errorf("got %+v", v)
	}
}

func TestACrashOfTheWorkerIsMended(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	b := attach(t, s, c, start(c, connection(c, nil), "ona", "right"))
	b.state("connected")
	b.say(0x90, "crash")
	if v := b.state("reconnecting"); v.Problem.Class != "worker" {
		t.Errorf("got %+v", v.Problem)
	}
	b.state("connected")
}

// What is typed while there is no connection is dropped, not kept for the next
// one: nobody can tell where it would go then.
func TestKeysWhileReconnectingAreDropped(t *testing.T) {
	t.Parallel()
	worker := fakePath(t)
	s := serverWith(t, worker)
	c := s.Admin()
	b := attach(t, s, c, start(c, connection(c, nil), "ona", "right"))
	b.state("connected")
	// The server answers a ping after it has dealt with everything sent before.
	dealtWith := func() {
		b.send(0x9e, 1)
		b.until("the echo", 0x5e, func([]byte) bool { return true })
	}
	release := hold(t, worker)
	b.say(0x90, "crash")
	b.state("reconnecting")
	b.send(0x82, 4, 1, 0, 30) // most likely before there is a new worker
	dealtWith()
	apptest.Eventually(t, "the new worker", func() bool { return len(launches(t, worker)) == 2 })
	b.send(0x82, 4, 1, 0, 31) // the new worker runs and has not connected
	dealtWith()
	release()
	b.state("connected")
	b.send(0x82, 4, 1, 0, 32)
	// The worker tells back what it gets, in order: the first has to be the last one.
	var got string
	b.until("a key", 0x20, func(m []byte) bool {
		got = string(m)
		return strings.HasPrefix(got, "82 ")
	})
	if got != "82 04010020" {
		t.Errorf("the worker got %q: a key typed while reconnecting was kept", got)
	}
}

// The first picture of a connection may be the only one that stands alone, so
// every new worker hears at once what the browser decodes.
func TestTheWorkerHearsWhatTheBrowserDecodes(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	b := attach(t, s, c, start(c, connection(c, nil), "ona", "right"))
	b.send(0x87, 1)
	b.text("87 01")
	b.until("the picture", 0x12, func(m []byte) bool { return string(m) == "picture" })
	b.say(0x90, "crash")
	b.state("reconnecting")
	b.text("87 01")
	b.send(0x87, 1, 1)
	b.closed(1008)
}

func TestDetachAndComeBack(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "right")
	b := attach(t, s, c, id)
	b.state("connected")
	_ = b.conn.Close(websocket.StatusNormalClosure, "")
	apptest.Eventually(t, "the detachment", func() bool {
		var v sessions.View
		c.Want(200, "GET", "/api/v1/sessions/"+id, nil, &v)
		return v.State == "detached"
	})
	b2 := attach(t, s, c, id)
	b2.state("connected")
	b2.text("86 01") // a full picture was asked for
	b3 := attach(t, s, c, id)
	b2.closed(4001)
	b3.state("connected")

	c.Put(200, "/api/v1/settings/sessions", object{"max_sessions": 10, "max_per_user": 3, "max_per_host": 0, "detach_seconds": 0, "idle_minutes": 30, "max_hours": 12,
		"reconnect_attempts": 2, "clipboard_kib": 100, "file_mib": 10, "session_files_mib": 10, "transfers": 2}, nil)
	time.Sleep(6 * time.Second) // the new limit arrives with the next check
	_ = b3.conn.Close(websocket.StatusNormalClosure, "")
	apptest.Eventually(t, "the end", func() bool {
		var v sessions.View
		c.Want(200, "GET", "/api/v1/sessions/"+id, nil, &v)
		return v.State == "expired" && v.EndReason == "detached"
	})
}

func TestTickets(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	c.Want(201, "POST", "/api/v1/users", object{"username": "eve", "password": "correct horse battery staple", "roles": []string{"editor"}}, nil)
	eve := s.SignIn("eve", "correct horse battery staple")
	conn := connection(c, nil)
	id, other := start(c, conn, "ona", "right"), start(c, conn, "ona", "right")
	refused := func(what string, c *apptest.Client, id, ticket, origin string) {
		t.Helper()
		if b, res := dial(t, s, c, id, ticket, origin); b != nil || res == nil || res.StatusCode != http.StatusForbidden {
			t.Errorf("%s: got %v", what, res)
		}
	}
	refused("no ticket", c, id, "", s.URL)
	refused("another origin", c, id, ticketFor(c, id), "https://evil.example.com")
	refused("no origin", c, id, ticketFor(c, id), "")
	refused("another session", c, id, ticketFor(c, other), s.URL)
	refused("another person", eve, id, ticketFor(c, id), s.URL)
	refused("another sign-in", s.Admin(), id, ticketFor(c, id), s.URL)
	eve.Want(404, "POST", "/api/v1/sessions/"+id+"/attach", nil, nil)
	eve.Want(404, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	eve.Want(404, "GET", "/api/v1/sessions/"+id, nil, nil)
	eve.Want(403, "GET", "/api/v1/sessions?all=true", nil, nil)
	once := ticketFor(c, id)
	if b, _ := dial(t, s, c, id, once, s.URL); b == nil {
		t.Fatal("a good ticket was refused")
	}
	refused("a used ticket", c, id, once, s.URL)
	s.WithToken(c.Token("connections:read", "connections:connect")).Want(403, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "a", "password": "b"}, nil)
	c.WithoutCSRF().Want(403, "POST", "/api/v1/sessions", object{"connection_id": conn}, nil)
}

func TestTheServerKeepsTheRules(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, object{"options": object{"view_only": true, "clipboard": "remote_to_local", "files": "disabled"}})
	id := start(c, conn, "ona", "right")
	b := attach(t, s, c, id)
	b.state("connected")
	b.send(0x82, 4, 1, 0, 30)
	b.say(0x90, "secret")
	b.send(0x86, 1)
	b.until("only what is allowed", 0x20, func(m []byte) bool {
		if strings.HasPrefix(string(m), "82") || strings.HasPrefix(string(m), "text") {
			t.Fatalf("%s got through", m)
		}
		return strings.HasPrefix(string(m), "86 01")
	})
	c.Want(403, "POST", "/api/v1/sessions/"+id+"/uploads", object{"files": []object{{"name": "a", "size": 1}}}, nil)
	var out sessions.OptionsResult
	c.Want(200, "PATCH", "/api/v1/sessions/"+id+"/options", object{"quality": "low_bandwidth", "wallpaper": false}, &out)
	if fmt.Sprint(out.Changes) != "[{quality applied} {wallpaper reconnect}]" {
		t.Errorf("got %v", out.Changes)
	}
	c.Want(200, "PATCH", "/api/v1/sessions/"+id+"/options", object{"view_only": false, "clipboard": "bidirectional", "files": "bidirectional"}, &out)
	if fmt.Sprint(out.Changes) != "[{view_only restricted} {clipboard restricted} {files restricted}]" {
		t.Errorf("a session lifted the connection's restrictions: %v", out.Changes)
	}
	b.until("the quality", 0x20, func(m []byte) bool { return strings.HasPrefix(string(m), "85 ") })
	c.Want(422, "PATCH", "/api/v1/sessions/"+id+"/options", object{"require_nla": false}, nil)

	b.send(0x81, 1) // only the server starts a worker
	b.closed(1008)
}

// A restriction reaches the sessions that are open already.
func TestAnOpenSessionFollowsItsConnection(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, nil)
	id := start(c, conn, "ona", "right")
	b := attach(t, s, c, id)
	b.state("connected")
	c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": "pc.example.com", "options": object{"view_only": true, "clipboard": "remote_to_local"}}, nil)
	var out sessions.OptionsResult
	c.Want(200, "PATCH", "/api/v1/sessions/"+id+"/options", object{"view_only": false, "clipboard": "bidirectional"}, &out)
	if fmt.Sprint(out.Changes) != "[{view_only restricted} {clipboard restricted}]" {
		t.Errorf("got %v", out.Changes)
	}
	b.send(0x82, 4, 1, 0, 30)
	b.say(0x90, "secret")
	// The echo of this marks the end. It comes back as clipboard text, so the
	// clipboard has to stay open in that direction. Attaching sends "86 01".
	b.send(0x86, 2)
	b.until("only what is allowed", 0x20, func(m []byte) bool {
		if strings.HasPrefix(string(m), "82") || strings.HasPrefix(string(m), "text") {
			t.Fatalf("%s got through", m)
		}
		return strings.HasPrefix(string(m), "86 02")
	})
}

func TestLimitsAndRules(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	conn := connection(c, nil)
	for range 3 {
		start(c, conn, "ona", "right")
	}
	c.Want(429, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "a", "password": "b"}, nil)
	c.Want(403, "POST", "/api/v1/sessions", object{"host": "127.0.0.1", "username": "a", "password": "b"}, nil)
	c.Want(403, "POST", "/api/v1/sessions", object{"host": "pc.example.com", "port": 22, "username": "a", "password": "b"}, nil)
	c.Want(422, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "a"}, nil)
}

func TestALostRightEndsTheSession(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	c.Want(201, "POST", "/api/v1/users", object{"username": "ona", "password": "correct horse battery staple", "roles": []string{"viewer"}}, nil)
	ona := s.SignIn("ona", "correct horse battery staple")
	conn := connection(c, object{"access": []string{"role:viewer"}})
	ona.Want(403, "POST", "/api/v1/sessions", object{"host": "pc.example.com", "username": "a", "password": "b"}, nil)
	b := attach(t, s, ona, start(ona, conn, "ona", "right"))
	b.state("connected")
	c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": "pc.example.com", "access": []string{"role:admin"}}, nil)
	if v := b.state("disconnected"); v.EndReason != "revoked" {
		t.Errorf("got %+v", v)
	}
	ona.Want(404, "GET", "/api/v1/connections/"+conn, nil, nil)
}

func TestSigningOutClosesTheScreen(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	b := attach(t, s, c, start(c, connection(c, nil), "ona", "right"))
	b.state("connected")
	c.Want(204, "POST", "/api/v1/auth/logout", nil, nil)
	b.closed(4002)
}

func TestFiles(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "right")
	b := attach(t, s, c, id)
	b.state("connected")

	size := sessions.ChunkSize + 1000
	var up sessions.UploadView
	c.Want(201, "POST", "/api/v1/sessions/"+id+"/uploads", object{"files": []object{{"name": `C:\tmp\lpt1.txt`, "size": size}, {"name": "tuščias.txt", "size": 0}}}, &up)
	if up.Files[0].Name != "_lpt1.txt" || up.Files[1].Name != "tuščias.txt" {
		t.Errorf("got %+v", up.Files)
	}
	put := func(want, offset int, data []byte) {
		t.Helper()
		res := c.Send(t.Context(), "PUT", fmt.Sprintf("/api/v1/sessions/%s/uploads/%d/0?offset=%d", id, up.Upload, offset), bytes.NewReader(data), http.Header{"Content-Type": {"application/octet-stream"}})
		defer func() { _ = res.Body.Close() }()
		if res.StatusCode != want {
			b, _ := io.ReadAll(res.Body)
			t.Fatalf("chunk at %d: got %d: %s", offset, res.StatusCode, b)
		}
	}
	data := bytes.Repeat([]byte("x"), size)
	put(409, 10, data[:10])
	put(200, 0, data[:sessions.ChunkSize])
	put(200, 0, data[:sessions.ChunkSize]) // a lost answer
	put(409, sessions.ChunkSize, make([]byte, 1001))
	put(200, sessions.ChunkSize, data[sessions.ChunkSize:])
	pasted, completed := false, false // in either order
	for !pasted || !completed {
		select {
		case m := <-b.got:
			pasted = pasted || string(m) == fmt.Sprintf("\x20pasted 0 0 %d", size)
			completed = completed || m[0] == 0x51 && strings.Count(string(m), `"completed"`) == 2
		case <-time.After(10 * time.Second):
			t.Fatalf("pasted: %v, completed: %v", pasted, completed)
		}
	}
	c.Want(422, "POST", "/api/v1/sessions/"+id+"/uploads", object{"files": []object{{"name": "big", "size": int64(2) << 30}}}, nil)

	b.say(0x90, "copy")
	b.until("the list", 0x21, func(m []byte) bool {
		if !strings.Contains(string(m), `"_con.txt"`) || strings.Contains(string(m), "..") {
			t.Errorf("got %s", m)
		}
		return true
	})
	res := c.Do(t.Context(), "GET", "/api/v1/sessions/"+id+"/files/7/0", nil, nil)
	got, err := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil || len(got) != 2_400_000 || !strings.HasPrefix(res.Header.Get("Content-Disposition"), "attachment") {
		t.Errorf("got %d bytes, %v, %v", len(got), err, res.Header)
	}
	res = c.Do(t.Context(), "GET", "/api/v1/sessions/"+id+"/files/7/1", nil, nil)
	if _, err = io.ReadAll(res.Body); err == nil {
		t.Error("a file that ended early looked complete")
	}
	_ = res.Body.Close()
	c.Want(404, "GET", "/api/v1/sessions/"+id+"/files/6/0", nil, nil)
	c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	apptest.Eventually(t, "removing the files", func() bool {
		left, _ := filepath.Glob(filepath.Join(s.DataDir(), "transfers", "*"))
		return len(left) == 0
	})
}

// Not parallel: a worker another test starts at that moment would inherit the
// lock of the database for an instant.
func TestARestartSettlesOldSessions(t *testing.T) {
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "right")
	left := filepath.Join(s.DataDir(), "transfers", "left")
	if err := os.WriteFile(left, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	s.Restart()
	var v sessions.View
	s.Admin().Want(200, "GET", "/api/v1/sessions/"+id, nil, &v)
	if v.EndReason != "server_restart" {
		t.Errorf("got %+v", v)
	}
	if _, err := os.Stat(left); err == nil {
		t.Error("an old upload is left")
	}
}

func TestSafeName(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{"a.txt": "a.txt", "../../etc/passwd": "passwd", `..\x`: "x", "NUL": "_NUL", "com1.log": "_com1.log", "a<b>.txt": "a_b_.txt",
		"trail. . ": "trail", "..": "", "evil\u202etxt.exe": "eviltxt.exe", "ąč🦆.pdf": "ąč🦆.pdf", "a\x00b": "ab", "": ""} {
		if got := sessions.SafeName(in); got != want {
			t.Errorf("%q became %q, want %q", in, got, want)
		}
	}
	if got := sessions.SafeName(strings.Repeat("ž", 400) + ".docx"); len(got) > 250 || !strings.HasSuffix(got, ".docx") {
		t.Errorf("got %d bytes", len(got))
	}
}
