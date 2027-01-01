package library_test

import (
	"io"
	"net/http"
	"net/netip"
	"testing"

	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
)

// behindProxy is a server that believes the test's X-Forwarded-For, so that a
// test can ask from several addresses.
func behindProxy(t *testing.T) *apptest.Client {
	t.Helper()
	return apptest.New(t, func(c *config.Config) { c.HTTP.TrustedProxies = []string{"127.0.0.1"} }).Anonymous()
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

// flood asks until the answer is 429. The limits refill meanwhile, so how many
// get through depends on the machine.
func flood(t *testing.T, c *apptest.Client, from func(i int) string) {
	t.Helper()
	for i := range 500 {
		switch status := icon(t, c, from(i), "/red/180"); status {
		case http.StatusOK:
		case http.StatusTooManyRequests:
			return
		default:
			t.Fatalf("got %d", status)
		}
	}
	t.Fatal("a flood is never refused")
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
	c := behindProxy(t)
	for range 10 {
		install(t, c, "192.0.2.1")
	}
}

func TestOneClientDoesNotUseUpTheShareOfOthers(t *testing.T) {
	t.Parallel()
	c := behindProxy(t)
	flood(t, c, one("192.0.2.1"))
	install(t, c, "192.0.2.2")
}

func TestIconsOfAllClientsTogetherAreLimited(t *testing.T) {
	t.Parallel()
	c := behindProxy(t)
	flood(t, c, func(i int) string { return netip.AddrFrom4([4]byte{198, 51, 100, byte(i % 250)}).String() })
}

// An IPv6 host has a whole /64 to ask from.
func TestIconLimitCountsAnIPv6NetworkAsOne(t *testing.T) {
	t.Parallel()
	c := behindProxy(t)
	// 40 addresses of one network use up the burst of one client, which is
	// half of the burst of all.
	from := func(i int) string {
		return netip.AddrFrom16([16]byte{0x20, 0x01, 0x0d, 0xb8, 14: byte(i >> 8), 15: byte(i)}).String()
	}
	flood(t, c, from)
	install(t, c, "2001:db8:0:1::1")
}

func TestRefusedIconsTakeNothingFromTheLimit(t *testing.T) {
	t.Parallel()
	c := behindProxy(t)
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
