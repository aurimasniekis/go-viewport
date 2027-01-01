package library_test

import (
	"io"
	"net/http"
	"net/netip"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aurimasniekis/go-viewport/internal/appicon"
	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
)

// behindProxy is a server that believes the test's X-Forwarded-For, so that a
// test can ask from several addresses. The time of its icon limit stands still,
// so nothing refills and the counts do not depend on the machine. It draws
// nothing, as real drawing is slow with the race detector.
func behindProxy(t *testing.T) (*apptest.Server, *apptest.Client) {
	t.Helper()
	s := apptest.New(t, func(c *config.Config) { c.HTTP.TrustedProxies = []string{"127.0.0.1"} })
	now := time.Now()
	s.Library.ReplaceIconClock(func() time.Time { return now })
	s.Library.ReplaceIconDrawing(func(string, string, appicon.Size) ([]byte, error) { return []byte("icon"), nil })
	return s, s.Anonymous()
}

// icon asks for an icon from an address and returns the status.
func icon(t *testing.T, c *apptest.Client, from, path string) int {
	t.Helper()
	res := c.Do(t.Context(), "GET", "/api/v1/app-icons"+path, nil, http.Header{"X-Forwarded-For": {from}})
	defer func() { _ = res.Body.Close() }()
	if _, err := io.Copy(io.Discard, res.Body); err != nil {
		t.Error(err)
	}
	if res.StatusCode == http.StatusTooManyRequests && res.Header.Get("Retry-After") == "" {
		t.Error("429 without Retry-After")
	}
	return res.StatusCode
}

// flood sends 100 requests at once, more than any burst, and wants exactly so
// many of them answered.
func flood(t *testing.T, c *apptest.Client, want int, from func(i int) string) {
	t.Helper()
	const n = 100
	status := make(chan int)
	for i := range n {
		go func() { status <- icon(t, c, from(i), "/red/180") }()
	}
	got := map[int]int{}
	for range n {
		got[<-status]++
	}
	if got[http.StatusOK] != want || got[http.StatusTooManyRequests] != n-want {
		t.Errorf("of %d requests at once: %v by status, want %d answered and the others 429", n, got, want)
	}
}

func one(address string) func(int) string { return func(int) string { return address } }

// install asks for the four icons of a manifest at once, as a phone does.
func install(t *testing.T, c *apptest.Client, from string) {
	t.Helper()
	status := make(chan int)
	paths := []string{"/blue/180?initials=AB", "/blue/192?initials=AB", "/blue/512?initials=AB", "/blue/maskable?initials=AB"}
	for _, path := range paths {
		go func() { status <- icon(t, c, from, path) }()
	}
	for range paths {
		if got := <-status; got != http.StatusOK {
			t.Errorf("installing: got %d", got)
		}
	}
}

func TestInstallingAppsIsNotLimited(t *testing.T) {
	t.Parallel()
	_, c := behindProxy(t)
	for range 10 {
		install(t, c, "192.0.2.1")
	}
}

func TestOneClientDoesNotUseUpTheShareOfOthers(t *testing.T) {
	t.Parallel()
	_, c := behindProxy(t)
	flood(t, c, 40, one("192.0.2.1"))
	install(t, c, "192.0.2.2")
}

func TestIconsOfAllClientsTogetherAreLimited(t *testing.T) {
	t.Parallel()
	_, c := behindProxy(t)
	flood(t, c, 80, func(i int) string { return netip.AddrFrom4([4]byte{198, 51, 100, byte(i)}).String() })
}

// What is used up comes back with time, and never more than the burst.
func TestTheIconLimitRefills(t *testing.T) {
	t.Parallel()
	s, c := behindProxy(t)
	start := time.Now()
	var passed atomic.Int64
	s.Library.ReplaceIconClock(func() time.Time { return start.Add(time.Duration(passed.Load())) })
	wait := func(d time.Duration) { passed.Add(int64(d)) }
	many := func(i int) string { return netip.AddrFrom4([4]byte{198, 51, 100, byte(i)}).String() }

	flood(t, c, 40, one("192.0.2.1"))
	wait(time.Second)
	flood(t, c, 5, one("192.0.2.1"))

	wait(time.Hour)
	flood(t, c, 80, many)
	wait(time.Second)
	flood(t, c, 10, many)

	wait(time.Hour)
	flood(t, c, 40, one("192.0.2.1"))
}

// An IPv6 host has a whole /64 to ask from.
func TestIconLimitCountsAnIPv6NetworkAsOne(t *testing.T) {
	t.Parallel()
	_, c := behindProxy(t)
	// Many addresses of one network get the burst of one client, which is
	// half of the burst of all.
	from := func(i int) string {
		return netip.AddrFrom16([16]byte{0x20, 0x01, 0x0d, 0xb8, 14: byte(i >> 8), 15: byte(i)}).String()
	}
	flood(t, c, 40, from)
	install(t, c, "2001:db8:0:1::1")
}

// A limit or a turn that the handler only has on paper does not count, so this
// asks the handler.
func TestTheHandlerDrawsOneIconAtATime(t *testing.T) {
	t.Parallel()
	s, c := behindProxy(t)
	const n = 4
	// The limit reads the time once for each request, just before the drawing.
	var asks atomic.Int32
	allAsked := make(chan struct{})
	now := time.Now()
	s.Library.ReplaceIconClock(func() time.Time {
		if asks.Add(1) == n {
			close(allAsked)
		}
		return now
	})
	var inside, drawn atomic.Int32
	var once sync.Once
	overlap := make(chan struct{})
	s.Library.ReplaceIconDrawing(func(string, string, appicon.Size) ([]byte, error) {
		if inside.Add(1) > 1 {
			once.Do(func() { close(overlap) })
		}
		defer inside.Add(-1)
		// The first drawing stays until the others had time to join it.
		if drawn.Add(1) == 1 {
			select {
			case <-allAsked:
			case <-time.After(30 * time.Second):
				// Fail here and not at the timeout of the whole package.
				t.Errorf("the limit read the time %d times for %d requests: does it still go by the clock of the test?", asks.Load(), n)
			}
			select {
			case <-overlap:
			case <-time.After(500 * time.Millisecond):
			}
		}
		return []byte("icon"), nil
	})
	install(t, c, "192.0.2.1")
	select {
	case <-overlap:
		t.Error("two drawings at once")
	default:
	}
	if got := drawn.Load(); got != n {
		t.Errorf("the replaced drawing ran %d times, want %d", got, n)
	}
}

func TestRefusedIconsTakeNothingFromTheLimit(t *testing.T) {
	t.Parallel()
	_, c := behindProxy(t)
	// More than any burst, both what the API and what the drawing refuses.
	for range 50 {
		for _, path := range []string{"/black/180", "/red/180?initials=a", "/red/180?initials=ABC"} {
			if got := icon(t, c, "192.0.2.1", path); got != http.StatusUnprocessableEntity {
				t.Fatalf("GET %s: got %d", path, got)
			}
		}
	}
	for range 10 {
		install(t, c, "192.0.2.1")
	}
}
