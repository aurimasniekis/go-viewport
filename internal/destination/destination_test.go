package destination

import (
	"context"
	"errors"
	"net/netip"
	"testing"
)

type names map[string][]string

func (n names) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	var out []netip.Addr
	for _, a := range n[host] {
		out = append(out, netip.MustParseAddr(a))
	}
	if out == nil {
		return nil, errors.New("no such host")
	}
	return out, nil
}

func TestResolve(t *testing.T) {
	dns := names{
		"pc.example.com": {"10.0.0.5"}, "both.example.com": {"fd00::5", "10.0.0.6"}, "rebind.example.com": {"10.0.0.5", "127.0.0.1"},
		"meta.example.com": {"169.254.169.254"}, "db.internal": {"10.9.0.1"},
	}
	open := Values{}
	for _, c := range []struct {
		name  string
		rules Values
		host  string
		port  int
		want  string
	}{
		{"a name", open, "PC.example.com.", 3389, "10.0.0.5"},
		{"IPv4 before IPv6", open, "both.example.com", 3389, "10.0.0.6"},
		{"an address", open, "[fd00::5]", 3389, "fd00::5"},
		{"a mapped address", open, "::ffff:10.0.0.7", 3389, "10.0.0.7"},
		{"loopback", open, "127.0.0.1", 3389, ""},
		{"mapped loopback", open, "::ffff:127.0.0.1", 3389, ""},
		{"loopback allowed", Values{AllowLoopback: true}, "127.0.0.1", 3389, "127.0.0.1"},
		{"one bad address among good ones", open, "rebind.example.com", 3389, ""},
		{"metadata", open, "meta.example.com", 3389, ""},
		{"metadata is never allowed", Values{AllowedNetworks: []string{"169.254.0.0/16"}}, "169.254.169.254", 3389, ""},
		{"unspecified", open, "0.0.0.0", 3389, ""},
		{"a number that is an address", open, "2130706433", 3389, ""},
		{"a hexadecimal address", open, "0x7f000001", 3389, ""},
		{"a URL", open, "http://pc.example.com", 3389, ""},
		{"another port", Values{AllowedPorts: []int{3389}}, "pc.example.com", 22, ""},
		{"a denied name", Values{DeniedHosts: []string{"*.internal"}}, "db.internal", 3389, ""},
		{"a denied network", Values{DeniedNetworks: []string{"10.9.0.0/16"}}, "db.internal", 3389, ""},
		{"not an allowed name", Values{AllowedHosts: []string{"*.example.com"}}, "db.internal", 3389, ""},
		{"an allowed name", Values{AllowedHosts: []string{"*.example.com"}}, "pc.example.com", 3389, "10.0.0.5"},
		{"an allowed network", Values{AllowedNetworks: []string{"10.0.0.0/24"}}, "pc.example.com", 3389, "10.0.0.5"},
		{"outside the allowed networks", Values{AllowedNetworks: []string{"10.0.0.0/24"}}, "db.internal", 3389, ""},
		{"no address", open, "nowhere.example.com", 3389, ""},
	} {
		got, err := c.rules.Resolve(t.Context(), dns, c.host, c.port)
		if c.want == "" && err == nil {
			t.Errorf("%s: %s was allowed", c.name, got)
		} else if c.want != "" && (err != nil || got.String() != c.want) {
			t.Errorf("%s: got %v, %v", c.name, got, err)
		}
	}
}
