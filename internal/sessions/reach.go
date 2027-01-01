package sessions

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/aurimasniekis/go-x/apperr"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
)

// A connection may have several addresses for one machine. Whether one of them
// answers is found out here and not by the worker: only a bare TCP connection
// tells "not reached" apart from everything that comes after it. A worker that
// reports a timeout may have sent the password already, and then no other
// address may be tried.

const (
	// dialTime is enough for a machine on a slow line, and for one packet that
	// was lost.
	dialTime = 3 * time.Second
	// stepTime is for the name and the connection of one address together.
	stepTime = 5 * time.Second
)

// Dial opens a TCP connection, as [net.Dialer.DialContext] does.
type Dial func(ctx context.Context, network, address string) (net.Conn, error)

// unreachable are the failures of a machine that was never reached.
//
//nolint:gochecknoglobals // read-only table
var unreachable = []string{"refused", "unreachable", "timeout", "dns"}

// place is the address a worker connects to.
type place struct {
	host    string
	addr    netip.Addr
	seconds int    // what is left of the time to connect
	missed  []miss // the addresses before it
}

// miss is an address that is not used, and the class of the reason.
type miss struct{ host, class string }

// unreached says that none of several addresses could be reached.
type unreached struct{ missed []miss }

func (u *unreached) Error() string { return u.failure().Message }

// failure names every address and why it failed. It has no address a name led
// to, since people see only the names.
func (u *unreached) failure() *rdp.Failure {
	class, parts := "", []string{}
	for _, m := range u.missed {
		why := map[string]string{"refused": "refused the connection", "timeout": "no answer in time", "dns": "the name was not found", "denied": "not allowed"}[m.class]
		if why == "" {
			why = "not reachable"
		}
		parts = append(parts, fmt.Sprintf("%s (%s)", m.host, why))
		switch {
		case m.class == "denied":
		case class == "":
			class = m.class
		case class != m.class:
			class = "unreachable"
		}
	}
	none := fmt.Sprintf("None of the %d addresses could be used", len(u.missed))
	return &rdp.Failure{Class: class, Message: none + ": " + strings.Join(parts, ", ") + ".", Brief: none + "."}
}

// barred is the refusal of every one of several addresses. Brief is what others
// than the person see: the refusal itself names one of the addresses.
type barred struct {
	err   error
	brief string
}

func (b *barred) Error() string { return b.err.Error() }

func (b *barred) Unwrap() error { return b.err }

// anyAllowed returns why none of the hosts is allowed, or nil.
func anyAllowed(rules destination.Values, hosts []string, port int) (err error) {
	for _, h := range hosts {
		e := rules.CheckName(h, port)
		if e == nil {
			return nil
		}
		if err == nil {
			err = e
		}
	}
	return err
}

// trying shows which address is tried. It reports false when the attempt is
// no longer wanted.
func (s *Session) trying(run int, host string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.run != run || !s.ended.IsZero() {
		return false
	}
	s.host = host
	if s.tries == 0 {
		s.setState("connecting")
	}
	s.tell()
	return true
}

// reach returns the first address that is allowed and answers, beginning with
// the one that worked last. The last one is not tried here: the worker has the
// rest of the time for it.
func (s *Session) reach(ctx context.Context, run int, hosts []string) (place, error) {
	s.mu.Lock()
	s.hosts = hosts
	login, good, total := s.login, s.good, time.Duration(*s.eff.Options.ConnectTimeout)*time.Second
	s.mu.Unlock()
	if i := slices.Index(hosts, good); i > 0 {
		hosts = slices.Insert(slices.Delete(slices.Clone(hosts), i, i+1), 0, good)
	}
	end := time.Now().Add(total)
	ctx = library.As(ctx, s.userID)

	var missed []miss
	var refusal error
	// skip notes an address that may not be used. Any other error ends the attempt.
	skip := func(host string, err error) error {
		var e *apperr.Error
		if !errors.As(err, &e) || e.Code != apperr.CodeForbidden {
			return err
		}
		missed = append(missed, miss{host, "denied"})
		if refusal == nil {
			refusal = err
		}
		return nil
	}
	var open []string
	for _, h := range hosts {
		if err := s.allowed(ctx, login, h); err == nil {
			open = append(open, h)
		} else if err := skip(h, err); err != nil {
			return place{}, err
		}
	}
	for i, h := range open {
		if !s.trying(run, h) {
			return place{}, context.Canceled
		}
		if i > 0 { // time went by
			if err := s.allowed(ctx, login, h); err != nil {
				if err := skip(h, err); err != nil {
					return place{}, err
				}
				continue
			}
		}
		rest, last := time.Until(end), i == len(open)-1
		step := rest
		if !last {
			step = min(stepTime, rest/time.Duration(len(open)-i))
		} else if len(open) == 1 {
			step = total + stepTime // looking up a name has a limit of its own
		}
		addr, class, err := s.look(ctx, h, step, !last)
		switch {
		case err != nil && class == "":
			if err := skip(h, err); err != nil {
				return place{}, err
			}
		case err != nil && len(hosts) == 1:
			return place{}, err
		case err != nil:
			missed = append(missed, miss{h, class})
		default:
			if len(open) > 1 {
				total = time.Until(end)
			}
			return place{host: h, addr: addr, seconds: max(1, int((total+time.Second-1)/time.Second)), missed: missed}, nil
		}
	}
	if !slices.ContainsFunc(missed, func(m miss) bool { return m.class != "denied" }) {
		if len(missed) > 1 {
			refusal = &barred{refusal, fmt.Sprintf("None of the %d addresses may be used.", len(missed))}
		}
		return place{}, refusal
	}
	return place{}, &unreached{missed}
}

// allowed checks the rules and the credential for an address, as they are now.
func (s *Session) allowed(ctx context.Context, login library.Login, host string) error {
	rules, _, _, err := s.m.rules(ctx)
	if err != nil {
		return err
	}
	if err := rules.CheckName(host, s.conn.Port); err != nil {
		return s.m.denied(ctx, s.conn, host, err)
	}
	return s.m.Library.MayUse(ctx, login, host)
}

// look resolves an address once to one that is allowed, and with knock sees
// whether it answers. class is set when the machine could not be reached.
func (s *Session) look(ctx context.Context, host string, limit time.Duration, knock bool) (addr netip.Addr, class string, err error) {
	rules, _, _, err := s.m.rules(ctx)
	if err != nil {
		return addr, "", err
	}
	timed, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	addr, err = rules.Resolve(timed, s.m.Resolver, host, s.conn.Port)
	var e *apperr.Error
	if errors.As(err, &e) && e.Code == destination.CodeDNS {
		return addr, "dns", err
	}
	if err != nil {
		return addr, "", s.m.denied(ctx, s.conn, host, err)
	}
	if !knock {
		return addr, "", nil
	}
	if err := answers(timed, s.m.Dial, netip.AddrPortFrom(addr, uint16(s.conn.Port))); err != nil { //nolint:gosec // a port
		return addr, unreachedClass(err), err
	}
	return addr, "", nil
}

// answers opens a connection to an address that was checked and closes it
// again. It sends nothing.
func answers(ctx context.Context, dial Dial, to netip.AddrPort) error {
	if dial == nil {
		dial = (&net.Dialer{}).DialContext
	}
	ctx, cancel := context.WithTimeout(ctx, dialTime)
	defer cancel()
	conn, err := dial(ctx, "tcp", to.String())
	if err == nil {
		_ = conn.Close()
	}
	return err
}

func unreachedClass(err error) string {
	var n net.Error
	switch {
	case errors.Is(err, syscall.ECONNREFUSED):
		return "refused"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &n) && n.Timeout():
		return "timeout"
	}
	return "unreachable"
}
