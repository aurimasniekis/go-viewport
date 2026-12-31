// Package destination decides which machines may be connected to.
//
// The address that was checked is the one that is connected: a name is
// resolved once, every address is checked, and the session gets the address.
package destination

import (
	"context"
	"net"
	"net/netip"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/netpolicy"

	"github.com/aurimasniekis/go-viewport/internal/settings"
)

// Values are the rules of the installation.
type Values struct {
	AllowedHosts    []string `json:"allowed_hosts" maxItems:"500" doc:"Names or patterns such as *.example.com, or addresses. Empty: every host the networks allow."`
	DeniedHosts     []string `json:"denied_hosts" maxItems:"500" doc:"Names or patterns that are always refused"`
	AllowedNetworks []string `json:"allowed_networks" maxItems:"500" doc:"Networks such as 10.0.0.0/8. Empty: every private and public network."`
	DeniedNetworks  []string `json:"denied_networks" maxItems:"500" doc:"Networks that are always refused"`
	AllowedPorts    []int    `json:"allowed_ports" maxItems:"100" doc:"Ports that may be connected to. Empty: every port."`
	AllowLoopback   bool     `json:"allow_loopback" doc:"Allow the machine ViewPort itself runs on"`
	QuickConnect    bool     `json:"quick_connect" doc:"Allow connecting to an address that is not in the library"`
}

// Section is the settings section of Values.
//
//nolint:gochecknoglobals // read-only definition
var Section = settings.Define("destinations", "Destinations",
	func() Values {
		return Values{AllowedHosts: []string{}, DeniedHosts: []string{}, AllowedNetworks: []string{}, DeniedNetworks: []string{}, AllowedPorts: []int{3389}, QuickConnect: true}
	},
	func(s *Values, v *apperr.Validation) {
		for name, list := range map[string]*[]string{"allowed_hosts": &s.AllowedHosts, "denied_hosts": &s.DeniedHosts} {
			*list = clean(*list)
			for i, h := range *list {
				(*list)[i] = Host(h)
				_, err := path.Match(h, "")
				v.Check(err == nil && !strings.ContainsAny(h, " /"), name, "%q is not a name or a pattern such as *.example.com", h)
			}
		}
		for name, list := range map[string]*[]string{"allowed_networks": &s.AllowedNetworks, "denied_networks": &s.DeniedNetworks} {
			*list = clean(*list)
			for _, n := range *list {
				_, err := netip.ParsePrefix(n)
				v.Check(err == nil, name, "%q is not a network such as 10.0.5.0/24", n)
			}
		}
		if s.AllowedPorts == nil {
			s.AllowedPorts = []int{}
		}
		for _, p := range s.AllowedPorts {
			v.Check(p > 0 && p < 65536, "allowed_ports", "%d is not a port", p)
		}
	}, nil)

func clean(in []string) []string {
	out := []string{}
	for _, s := range in {
		if s = strings.TrimSpace(s); s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// Host brings a host name to the form it is compared in.
func Host(h string) string {
	h = strings.ToLower(strings.TrimSpace(h))
	h = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	return strings.TrimSuffix(h, ".")
}

// CheckHost says whether h is a plain host name or address.
func CheckHost(h string) bool {
	if _, err := netip.ParseAddr(h); err == nil {
		return true
	}
	if h == "" || len(h) > 253 {
		return false
	}
	for label := range strings.SplitSeq(h, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' && c != '_' {
				return false
			}
		}
	}
	// A number, or hexadecimal, would be read as an address by some resolvers.
	last := h[strings.LastIndexByte(h, '.')+1:]
	return strings.Trim(last, "0123456789") != "" && !strings.HasPrefix(last, "0x")
}

// Match reports whether host matches one of the patterns. An address also
// matches a network.
func Match(patterns []string, host string) bool {
	host = Host(host)
	addr, isAddr := netip.ParseAddr(host)
	for _, p := range patterns {
		if ok, err := path.Match(Host(p), host); err == nil && ok {
			return true
		}
		if n, err := netip.ParsePrefix(p); err == nil && isAddr == nil && n.Contains(addr.Unmap()) {
			return true
		}
	}
	return false
}

func refused(format string, args ...any) error {
	return apperr.New(apperr.CodeForbidden, format, args...)
}

// CheckName applies what can be said without resolving the name.
func (s Values) CheckName(host string, port int) error {
	host = Host(host)
	switch {
	case !CheckHost(host):
		var v apperr.Validation
		v.Add("host", "must be a name or an address")
		return v.Err()
	case len(s.AllowedPorts) > 0 && !slices.Contains(s.AllowedPorts, port):
		return refused("connections to port %d are not allowed", port)
	case Match(s.DeniedHosts, host):
		return refused("connections to %s are not allowed", host)
	case len(s.AllowedHosts) > 0 && !Match(s.AllowedHosts, host):
		return refused("%s is not one of the allowed hosts", host)
	}
	if a, err := netip.ParseAddr(host); err == nil {
		return s.checkAddr(a)
	}
	return nil
}

func (s Values) checkAddr(a netip.Addr) error {
	a = a.WithZone("").Unmap()
	in := func(list []string) bool {
		return slices.ContainsFunc(list, func(n string) bool {
			p, err := netip.ParsePrefix(n)
			return err == nil && p.Contains(a)
		})
	}
	switch {
	case a.IsLoopback() && !s.AllowLoopback:
		return refused("connections to the ViewPort server itself are not allowed")
	case in(s.DeniedNetworks):
		return refused("connections to %s are not allowed", a)
	case len(s.AllowedNetworks) > 0 && !in(s.AllowedNetworks):
		return refused("%s is not in one of the allowed networks", a)
	}
	// Addresses that are never a desktop: link-local, metadata, multicast.
	if err := (netpolicy.Policy{AllowPrivate: true}).CheckAddr(a); err != nil {
		return refused("%s cannot be connected to", a)
	}
	return nil
}

// Resolver looks up the addresses of a name. [net.Resolver] is one.
type Resolver interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

// CodeDNS marks a name that has no address.
const CodeDNS = apperr.Code("dns")

// Resolve checks host and port and returns the address to connect to. A name
// with one address that is not allowed is refused, whatever the others are.
func (s Values) Resolve(ctx context.Context, r Resolver, host string, port int) (netip.Addr, error) {
	host = Host(host)
	if err := s.CheckName(host, port); err != nil {
		return netip.Addr{}, err
	}
	if a, err := netip.ParseAddr(host); err == nil {
		return a.Unmap(), nil
	}
	if r == nil {
		r = net.DefaultResolver
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	addrs, err := r.LookupNetIP(ctx, "ip", host)
	if err != nil || len(addrs) == 0 {
		return netip.Addr{}, apperr.New(CodeDNS, "the name %s has no address", host)
	}
	for _, a := range addrs {
		if err := s.checkAddr(a); err != nil {
			return netip.Addr{}, err
		}
	}
	// IPv4 first: a container often has no IPv6 route.
	for _, a := range addrs {
		if a.Unmap().Is4() {
			return a.Unmap(), nil
		}
	}
	return addrs[0], nil
}
