package sessions_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/aurimasniekis/go-viewport/internal/app"
	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/sessions"
)

const (
	cable = "cable.example.com"
	wifi  = "wifi.example.com"
	vpn   = "vpn.example.com"
)

// lan is a network in which every machine answers that is not in down.
type lan struct {
	mu    sync.Mutex
	down  map[string]string // by name: silent, refused, unreachable or dns
	dials []string
}

func (*lan) addresses() map[string]string {
	return map[string]string{cable: "192.0.2.1", wifi: "192.0.2.2", vpn: "198.51.100.3"}
}

func (l *lan) set(host, how string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.down[host] = how
}

func (l *lan) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.down[host] == "dns" {
		return nil, errors.New("no such host")
	}
	return []netip.Addr{netip.MustParseAddr(l.addresses()[host])}, nil
}

func (l *lan) dial(ctx context.Context, _, address string) (net.Conn, error) {
	l.mu.Lock()
	ip, _, _ := net.SplitHostPort(address)
	how := ""
	for host, a := range l.addresses() {
		if a == ip {
			how = l.down[host]
			l.dials = append(l.dials, host)
		}
	}
	l.mu.Unlock()
	switch how {
	case "silent":
		<-ctx.Done()
		return nil, ctx.Err()
	case "refused":
		return nil, &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}
	case "unreachable":
		return nil, &net.OpError{Op: "dial", Err: syscall.EHOSTUNREACH}
	}
	a, b := net.Pipe()
	_ = b.Close()
	return a, nil
}

func (l *lan) dialed() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.dials)
}

func inLAN(t *testing.T) (s *apptest.Server, l *lan, started func() []launch) {
	t.Helper()
	worker := fakePath(t)
	l = &lan{down: map[string]string{}}
	s = apptest.NewWith(t, func(o *app.Options) { o.Resolver, o.Dial = l, l.dial }, func(c *config.Config) { c.RDP.Worker = worker })
	s.Work()
	return s, l, func() []launch { return launches(t, worker) }
}

func hostsOf(list []launch) string {
	var out []string
	for _, x := range list {
		out = append(out, strings.TrimSuffix(x.Host, ".example.com"))
	}
	return strings.Join(out, " ")
}

func several(c *apptest.Client, extra object, hosts ...string) string {
	body := object{"host": hosts[0], "fallback_hosts": hosts[1:]}
	for k, v := range extra {
		body[k] = v
	}
	return connection(c, body)
}

func destinations(c *apptest.Client, extra object) {
	body := object{"allowed_hosts": []string{}, "denied_hosts": []string{}, "allowed_networks": []string{}, "denied_networks": []string{},
		"allowed_ports": []int{3389}, "allow_loopback": false, "quick_connect": true}
	for k, v := range extra {
		body[k] = v
	}
	c.Put(200, "/api/v1/settings/destinations", body, nil)
}

type auditLog struct {
	Items []struct {
		Action  string
		Details map[string]any
	}
}

func audited(c *apptest.Client, action string) (hosts []string) {
	var log auditLog
	c.Want(200, "GET", "/api/v1/audit-events?limit=100&action="+action, nil, &log)
	for _, e := range log.Items {
		hosts = append(hosts, fmt.Sprint(e.Details["host"]))
	}
	return hosts
}

func TestASilentAddressLeadsToTheNext(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	l.set(cable, "silent")
	conn := several(c, nil, cable, wifi)
	begin := time.Now()
	id := start(c, conn, "ona", "right")
	v := attach(t, s, c, id).state("connected")
	if took := time.Since(begin); took > 6*time.Second {
		t.Errorf("it took %v", took)
	}
	if v.Host != wifi || !slices.Equal(v.Hosts, []string{cable, wifi}) {
		t.Errorf("connected to %s of %v", v.Host, v.Hosts)
	}
	got := started()
	if len(got) != 1 || got[0].Host != wifi || got[0].Address != "192.0.2.2" || got[0].TimeoutSeconds < 14 || got[0].TimeoutSeconds > 18 {
		t.Errorf("started %+v", got)
	}
	if d := l.dialed(); !slices.Equal(d, []string{cable}) {
		t.Errorf("dialed %v; the last address is for the worker alone", d)
	}
	c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	apptest.Eventually(t, "the history", func() bool {
		var page struct{ Items []sessions.View }
		c.Want(200, "GET", "/api/v1/history?connection_id="+conn, nil, &page)
		return len(page.Items) == 1 && page.Items[0].Host == wifi && page.Items[0].State == "disconnected"
	})
	if h := audited(c, "session.connected"); !slices.Equal(h, []string{wifi}) {
		t.Errorf("the audit log has %v", h)
	}
}

// The limit of the option holds for all addresses together.
func TestAllAddressesShareTheTime(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	l.set(cable, "silent")
	l.set(wifi, "silent")
	begin := time.Now()
	attach(t, s, c, start(c, several(c, object{"options": object{"connect_timeout": 5}}, cable, wifi, vpn), "ona", "right")).state("connected")
	if took := time.Since(begin); took > 5*time.Second {
		t.Errorf("it took %v", took)
	}
	if got := started(); len(got) != 1 || got[0].Host != vpn || got[0].TimeoutSeconds < 1 || got[0].TimeoutSeconds > 2 {
		t.Errorf("started %+v", got)
	}
}

func TestEveryWayOfNotBeingReachedLeadsToTheNext(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"refused", "unreachable", "dns"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			s, l, started := inLAN(t)
			c := s.Admin()
			l.set(cable, how)
			attach(t, s, c, start(c, several(c, nil, cable, wifi), "ona", "right")).state("connected")
			if got := hostsOf(started()); got != "wifi" {
				t.Errorf("started for %s", got)
			}
		})
	}
}

// What a machine answered is an answer, also when it is no. The password must
// not go from one machine to the next.
func TestAnAnswerIsNotFollowedByTheNextAddress(t *testing.T) {
	t.Parallel()
	s, _, started := inLAN(t)
	c := s.Admin()
	c.Put(200, "/api/v1/settings/sessions", object{"max_sessions": 20, "max_per_user": 20, "max_per_host": 0, "detach_seconds": 60, "idle_minutes": 30, "max_hours": 12,
		"reconnect_attempts": 2, "clipboard_kib": 100, "file_mib": 10, "session_files_mib": 10, "transfers": 2}, nil)
	conn := several(c, nil, cable, wifi)
	for i, x := range []struct{ user, password, class string }{
		{"ona", "wrong", "authentication"}, {"shows one", "right", "certificate"}, {"account", "right", "account"},
		{"negotiation", "right", "negotiation"}, {"protocol", "right", "protocol"}, {"timeout", "right", "timeout"},
	} {
		v := attach(t, s, c, start(c, conn, x.user, x.password)).state("failed")
		if v.Problem.Class != x.class || v.Host != cable {
			t.Errorf("%s: got %+v at %s", x.class, v.Problem, v.Host)
		}
		if got := started(); len(got) != i+1 || got[i].Host != cable {
			t.Fatalf("%s: started for %s", x.class, hostsOf(got))
		}
	}
}

func TestARefusedAddressIsNeverDialed(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable, vpn, wifi)
	l.set(vpn, "refused")
	// One is refused by its name, the other by what the name leads to.
	for _, rule := range []object{{"denied_hosts": []string{cable}}, {"denied_networks": []string{"192.0.2.1/32"}}} {
		destinations(c, rule)
		id := start(c, conn, "ona", "right")
		if v := attach(t, s, c, id).state("connected"); v.Host != wifi {
			t.Errorf("connected to %s", v.Host)
		}
		c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	}
	if d := l.dialed(); !slices.Equal(d, []string{vpn, vpn}) {
		t.Errorf("dialed %v", d)
	}
	if h := audited(c, "access.denied"); !slices.Equal(h, []string{cable, cable}) {
		t.Errorf("the audit log has %v", h)
	}

	destinations(c, object{"denied_hosts": []string{"*.example.com"}})
	c.Want(403, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "a", "password": "b"}, nil)
	destinations(c, object{"denied_networks": []string{"192.0.2.0/24", "198.51.100.0/24"}})
	id := start(c, conn, "ona", "right")
	if v := attach(t, s, c, id).state("failed"); v.EndReason != "denied" || v.Problem.Retry {
		t.Errorf("got %+v", v.Problem)
	}
	// Others see that every address was refused, not which addresses there are.
	c.Want(201, "POST", "/api/v1/users", object{"username": "boss", "password": "correct horse battery staple", "roles": []string{"admin"}}, nil)
	boss := s.SignIn("boss", "correct horse battery staple")
	apptest.Eventually(t, "the failure in the history", func() bool {
		var row sessions.View
		boss.Want(200, "GET", "/api/v1/sessions/"+id, nil, &row)
		return row.EndMessage == "None of the 3 addresses may be used."
	})
	if got := hostsOf(started()); got != "wifi wifi" || len(l.dialed()) != 2 {
		t.Errorf("started for %s, dialed %v", got, l.dialed())
	}
}

// Trust is for one address. Each asks for its own, and what it shows is not a
// reason to try the next.
func TestEachAddressHasItsOwnCertificate(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable, wifi, vpn)
	asks := func(host string) {
		t.Helper()
		before := len(started())
		id := start(c, conn, "shows one", "right")
		b := attach(t, s, c, id)
		v := b.state("failed")
		if v.Problem.Class != "certificate" || v.Host != host || v.Problem.Certificate.Host != host {
			t.Fatalf("got %+v at %s", v.Problem, v.Host)
		}
		if got := started()[before:]; len(got) != 1 || got[0].Host != host || got[0].PinsOnly || len(got[0].Pins) != 0 {
			t.Errorf("started %+v", got)
		}
		c.Want(200, "POST", "/api/v1/certificates/"+v.Problem.Certificate.ID+"/trust", object{}, nil)
		c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{}, nil)
		b.state("connected")
		c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
	}
	asks(cable)
	l.set(cable, "refused")
	asks(wifi) // the same certificate, and still a question
	// Another one than the trusted one.
	before := len(started())
	v := attach(t, s, c, start(c, conn, "shows its own", "right")).state("failed")
	if v.Problem.Class != "certificate_changed" || v.Host != wifi {
		t.Errorf("got %+v at %s", v.Problem, v.Host)
	}
	if got := started()[before:]; len(got) != 1 || got[0].Host != wifi || !got[0].PinsOnly || len(got[0].Pins) != 1 {
		t.Errorf("started %+v", got)
	}
}

// Who may edit a connection but not trust certificates cannot make one count
// for the machine by adding an address that has it.
func TestAnAddedAddressBringsNoTrust(t *testing.T) {
	t.Parallel()
	s, _, started := inLAN(t)
	c := s.Admin()
	// The fake shows this certificate everywhere; it is trusted for the added address.
	sum := sha256.Sum256([]byte("certificate"))
	c.Want(201, "POST", "/api/v1/certificates", object{"host": vpn, "port": 3389, "sha256": hex.EncodeToString(sum[:])}, nil)
	conn := connection(c, object{"host": cable})
	c.Want(201, "POST", "/api/v1/users", object{"username": "ed", "password": "correct horse battery staple", "roles": []string{"editor"}}, nil)
	ed := s.SignIn("ed", "correct horse battery staple")
	ed.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": cable, "fallback_hosts": []string{vpn}}, nil)
	v := attach(t, s, c, start(c, conn, "shows one", "right")).state("failed")
	if v.Problem.Class != "certificate" || v.Host != cable {
		t.Errorf("got %+v at %s", v.Problem, v.Host)
	}
	if got := started(); len(got) != 1 || got[0].Host != cable || len(got[0].Pins) != 0 {
		t.Errorf("started %+v", got)
	}
}

// Out of the dock and back: the session moves to the other address, and a
// later break begins with the one that worked last.
func TestReconnectingBeginsWithTheLastGoodAddress(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	b := attach(t, s, c, start(c, several(c, nil, cable, wifi), "ona", "right"))
	if v := b.state("connected"); v.Host != cable {
		t.Fatalf("connected to %s", v.Host)
	}
	l.set(cable, "unreachable")
	b.say(0x90, "crash")
	b.state("reconnecting")
	if v := b.state("connected"); v.Host != wifi || v.Reconnects != 1 {
		t.Errorf("connected to %s after %d", v.Host, v.Reconnects)
	}
	l.set(cable, "")
	before := len(l.dialed())
	b.say(0x90, "crash")
	b.state("reconnecting")
	if v := b.state("connected"); v.Host != wifi {
		t.Errorf("connected to %s", v.Host)
	}
	if d := l.dialed()[before:]; !slices.Equal(d, []string{wifi}) {
		t.Errorf("dialed %v", d)
	}
	if got := hostsOf(started()); got != "cable wifi wifi" {
		t.Errorf("started for %s", got)
	}
	apptest.Eventually(t, "the audit entry", func() bool { return slices.Equal(audited(c, "session.reconnected"), []string{wifi}) })
}

func TestNoAddressAnswers(t *testing.T) {
	t.Parallel()
	s, l, _ := inLAN(t)
	c := s.Admin()
	destinations(c, object{"denied_hosts": []string{vpn}})
	l.set(cable, "refused")
	l.set(wifi, "dns")
	id := start(c, several(c, nil, cable, vpn, wifi), "ona", "right")
	b := attach(t, s, c, id)
	v := b.state("failed")
	want := "None of the 3 addresses could be used: vpn.example.com (not allowed), cable.example.com (refused the connection), wifi.example.com (the name was not found)."
	if v.Problem.Class != "unreachable" || v.Problem.Message != want || !v.Problem.Retry || v.Host != cable {
		t.Errorf("got %+v at %s", v.Problem, v.Host)
	}
	// Others see that it failed, not which addresses there are.
	const brief = "None of the 3 addresses could be used."
	c.Want(201, "POST", "/api/v1/users", object{"username": "boss", "password": "correct horse battery staple", "roles": []string{"admin"}}, nil)
	boss := s.SignIn("boss", "correct horse battery staple")
	apptest.Eventually(t, "the failure in the history", func() bool {
		var row sessions.View
		boss.Want(200, "GET", "/api/v1/sessions/"+id, nil, &row)
		return row.EndMessage == brief && row.Problem == nil && row.Hosts == nil
	})
	var live struct{ Items []sessions.View }
	boss.Want(200, "GET", "/api/v1/sessions?all=true", nil, &live)
	if len(live.Items) != 1 || live.Items[0].EndMessage != brief || live.Items[0].Problem != nil || live.Items[0].Hosts != nil {
		t.Errorf("an administrator sees %+v", live.Items)
	}
	l.set(wifi, "")
	c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{}, nil)
	b.state("connected")

	// The worker finds out about the last one.
	l.set(cable, "silent")
	v = attach(t, s, c, start(c, several(c, nil, cable, wifi), "timeout", "right")).state("failed")
	if v.Problem.Class != "timeout" || !strings.Contains(v.Problem.Message, "2 addresses") || strings.Contains(v.Problem.Message, "192.0.2.") {
		t.Errorf("got %+v", v.Problem)
	}
}

func TestConnectionsThatShareAnAddressAreOneMachine(t *testing.T) {
	t.Parallel()
	s, _, _ := inLAN(t)
	c := s.Admin()
	c.Put(200, "/api/v1/settings/sessions", object{"max_sessions": 10, "max_per_user": 5, "max_per_host": 1, "detach_seconds": 60, "idle_minutes": 30, "max_hours": 12,
		"reconnect_attempts": 2, "clipboard_kib": 100, "file_mib": 10, "session_files_mib": 10, "transfers": 2}, nil)
	start(c, several(c, nil, cable, wifi), "ona", "right")
	c.Want(429, "POST", "/api/v1/sessions", object{"connection_id": several(c, nil, vpn, wifi), "username": "a", "password": "b"}, nil)
	start(c, several(c, nil, vpn), "ona", "right")
}

func TestAnEditDuringASession(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable, wifi)
	b := attach(t, s, c, start(c, conn, "ona", "right"))
	b.state("connected")
	put := func(hosts ...string) {
		c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": hosts[0], "fallback_hosts": hosts[1:]}, nil)
	}
	// The address in use moved down the list, and somebody added another.
	put(vpn, cable, wifi)
	time.Sleep(6 * time.Second) // one check
	b.say(0x90, "still there")
	b.text("text still there")
	// A password typed for the old list does not go to the new address.
	l.set(cable, "refused")
	b.say(0x90, "crash")
	b.state("reconnecting")
	if v := b.state("connected"); v.Host != wifi {
		t.Errorf("connected to %s", v.Host)
	}
	if got := hostsOf(started()); got != "cable wifi" || slices.Contains(l.dialed(), vpn) {
		t.Errorf("started for %s, dialed %v", got, l.dialed())
	}
	put(vpn, cable)
	if v := b.state("disconnected"); v.EndReason != "revoked" {
		t.Errorf("got %+v", v)
	}
}

func TestARememberedPasswordCoversTheAddressesItWasSavedFor(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable, wifi)
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona", "password": "right", "remember": true}, &v)
	attach(t, s, c, v.ID).state("connected")
	var creds struct{ Items []library.Credential }
	apptest.Eventually(t, "the password", func() bool {
		c.Want(200, "GET", "/api/v1/credentials", nil, &creds)
		return len(creds.Items) == 1
	})
	if !slices.Equal(creds.Items[0].Hosts, []string{cable, wifi}) {
		t.Errorf("saved for %v", creds.Items[0].Hosts)
	}
	c.Want(204, "DELETE", "/api/v1/sessions/"+v.ID, nil, nil)

	// Somebody puts an address of their own in front of the others.
	c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": vpn, "fallback_hosts": []string{cable, wifi}}, nil)
	l.set(cable, "refused")
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn}, &v)
	if v := attach(t, s, c, v.ID).state("connected"); v.Host != wifi {
		t.Errorf("connected to %s", v.Host)
	}
	if got := hostsOf(started()); got != "cable wifi" || slices.Contains(l.dialed(), vpn) {
		t.Errorf("started for %s, dialed %v", got, l.dialed())
	}
}

func TestTheStatusNamesAddressesWithoutTheSavedPassword(t *testing.T) {
	t.Parallel()
	s, _, _ := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable)
	status := func(c *apptest.Client) (out sessions.Status) {
		c.Want(200, "GET", "/api/v1/connections/"+conn+"/status", nil, &out)
		return out
	}
	save := func() {
		t.Helper()
		var v sessions.View
		c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona", "password": "right", "remember": true}, &v)
		attach(t, s, c, v.ID).state("connected")
		apptest.Eventually(t, "the password", func() bool { x := status(c); return x.SavedLogin && len(x.SavedLoginMissing) == 0 })
		c.Want(204, "DELETE", "/api/v1/sessions/"+v.ID, nil, nil)
	}
	put := func(extra object, hosts ...string) {
		body := object{"name": "PC", "host": hosts[0], "fallback_hosts": hosts[1:]}
		for k, v := range extra {
			body[k] = v
		}
		c.Put(200, "/api/v1/connections/"+conn, body, nil)
	}
	if x := status(c); x.SavedLogin || x.SavedLoginMissing != nil {
		t.Errorf("before anything is saved: %+v", x)
	}
	save()
	put(nil, vpn, cable, wifi)
	if x := status(c); !x.SavedLogin || !slices.Equal(x.SavedLoginMissing, []string{vpn, wifi}) {
		t.Errorf("after two were added: %+v", x)
	}
	// It is about one's own password, not that of somebody else or a shared one.
	c.Want(201, "POST", "/api/v1/users", object{"username": "jonas", "password": "correct horse battery staple", "roles": []string{"admin"}}, nil)
	if x := status(s.SignIn("jonas", "correct horse battery staple")); x.SavedLogin || x.SavedLoginMissing != nil {
		t.Errorf("somebody else sees %+v", x)
	}
	save()

	var cr struct{ ID string }
	c.Want(201, "POST", "/api/v1/credentials?shared=true", object{"name": "svc", "kind": "password", "username": "svc", "password": "right", "hosts": []string{cable}}, &cr)
	put(object{"credential_id": cr.ID}, cable, "new.example.com")
	if x := status(c); x.SavedLoginMissing != nil {
		t.Errorf("with a shared credential: %+v", x)
	}
}

// The list may change between the start of a session and the sign-in.
func TestAPasswordIsNotRememberedForARemovedAddress(t *testing.T) {
	t.Parallel()
	s, _, _ := inLAN(t)
	c := s.Admin()
	conn := several(c, nil, cable, wifi)
	id := start(c, conn, "ona", "wrong")
	b := attach(t, s, c, id)
	b.state("failed")
	c.Put(200, "/api/v1/connections/"+conn, object{"name": "PC", "host": cable, "fallback_hosts": []string{vpn}}, nil)
	c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{"password": "right", "remember": true}, nil)
	b.state("connected")
	var creds struct{ Items []library.Credential }
	apptest.Eventually(t, "the password", func() bool {
		c.Want(200, "GET", "/api/v1/credentials", nil, &creds)
		return len(creds.Items) == 1
	})
	if !slices.Equal(creds.Items[0].Hosts, []string{cable}) {
		t.Errorf("saved for %v", creds.Items[0].Hosts)
	}
}

// What a credential may be used for is asked again before every attempt.
func TestACredentialIsCheckedForEachAddress(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	cred := object{"name": "svc", "kind": "password", "username": "svc", "password": "right", "hosts": []string{"*.example.com"}}
	var cr struct{ ID string }
	c.Want(201, "POST", "/api/v1/credentials?shared=true", cred, &cr)
	conn := several(c, object{"credential_id": cr.ID}, cable, wifi)
	only := func(hosts ...string) {
		c.Put(200, "/api/v1/credentials/"+cr.ID, object{"name": "svc", "kind": "password", "username": "svc", "hosts": hosts}, nil)
	}
	only(wifi)
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn}, &v)
	b := attach(t, s, c, v.ID)
	if v := b.state("connected"); v.Host != wifi {
		t.Errorf("connected to %s", v.Host)
	}
	only(vpn)
	b.say(0x90, "crash")
	if v := b.state("failed"); v.EndReason != "denied" {
		t.Errorf("got %+v", v.Problem)
	}
	if got := hostsOf(started()); got != "wifi" || len(l.dialed()) != 0 {
		t.Errorf("started for %s, dialed %v", got, l.dialed())
	}
	c.Want(403, "POST", "/api/v1/sessions", object{"connection_id": conn}, nil)
}

// A connection with one address behaves as it always did.
func TestOneAddressIsNotProbed(t *testing.T) {
	t.Parallel()
	s, l, started := inLAN(t)
	c := s.Admin()
	conn := connection(c, object{"host": cable})
	v := attach(t, s, c, start(c, conn, "ona", "right")).state("connected")
	if got := started(); v.Hosts != nil || len(l.dialed()) != 0 || len(got) != 1 || got[0].TimeoutSeconds != 20 {
		t.Errorf("hosts %v, dialed %v, started %+v", v.Hosts, l.dialed(), got)
	}
	l.set(cable, "dns")
	if v := attach(t, s, c, start(c, conn, "ona", "right")).state("failed"); v.Problem.Class != "dns" || v.Problem.Message != "the name cable.example.com has no address" {
		t.Errorf("got %+v", v.Problem)
	}
}
